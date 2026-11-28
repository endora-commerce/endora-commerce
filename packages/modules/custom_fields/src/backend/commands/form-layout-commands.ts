import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  OPERATOR_KINDS,
  type FormLayoutFieldInput,
  type FormLayoutOverrideRow,
  type OperatorKind,
} from '@endora-commerce/contracts';
import { applyUndo, type Command, type RevertRecord, type UndoResult } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { FormLayoutRegistry, FormLayoutRekey } from '@endora-commerce/platform/kernel';
import { FORM_LAYOUT_OVERRIDE_UNIQUE, FormLayoutOverride } from '../entities/form-layout-override.entity.js';

/**
 * The operator form layout's Commands (`specs/193-admin-form-extensions/`
 * FR-093, FR-099, `contracts/operator-form-layout.md` §5, Principle XIII):
 *
 * - `custom_fields.form_layout.set` — one form, a batch of fields, each the
 *   whole operator state of its row under the `version` the screen read;
 * - `custom_fields.form_layout.reset` — one form, some or all of its rows;
 * - `custom_fields.form_layout.rekey` — the boot rewrite of rows on a live
 *   deprecated alias, one Command per form, by the system actor;
 * - `custom_fields.form_layout.undo` — the undo of a `set` or `reset`,
 *   all-or-nothing per row, refusing a row whose `version` moved since.
 *
 * None is hookable: they change configuration, not a domain record.
 *
 * **Audit state is names only.** A row is recorded as its key, its `version`,
 * the kinds it sets and the keys its position names — never the operator's
 * text. What undo restores is the Command's own revert state (`revert` on the
 * result, `RevertRecord[]` keyed by field key), never the audit entry
 * (`specs/conventions/audit-state.md` §4).
 *
 * Every refusal throws, so the bus rolls the transaction back: a stale
 * `version`, and a concurrent first write of the same (form, key) — which the
 * unique key refuses by name — are both `409 FORM_LAYOUT_VERSION_CONFLICT`.
 */

export const FORM_LAYOUT_ACTIONS = {
  set: 'custom_fields.form_layout.set',
  reset: 'custom_fields.form_layout.reset',
  rekey: 'custom_fields.form_layout.rekey',
  undo: 'custom_fields.form_layout.undo',
} as const;

const OBJECT_TYPE = 'admin_form';

/** What a row holds, without its identity and version. `null` is "no row". */
export interface FormLayoutRowContent {
  readonly labels: Readonly<Record<string, string>> | null;
  readonly helps: Readonly<Record<string, string>> | null;
  readonly placeholders: Readonly<Record<string, string>> | null;
  readonly section: string | null;
  readonly before: string | null;
  readonly after: string | null;
  readonly hidden: boolean;
  readonly readOnly: boolean;
}

/** What `set`, `reset` and `undo` answer: the form's rows after the write, and what undoes it. */
export interface FormLayoutWriteResult {
  readonly formId: string;
  readonly rows: FormLayoutOverrideRow[];
  /** Per changed key: the content before, and the `version` the write left (0: no row). */
  readonly revert: RevertRecord[];
}

/**
 * A loaded entity as the port's row. The ORM hydrates a SQL `NULL` as
 * `undefined` (`forceUndefined`), and the row type — which the layering reads
 * with `!== null` — says `null`; every reader goes through here.
 */
export function toRow(entity: FormLayoutOverride): FormLayoutOverrideRow {
  return {
    id: entity.id,
    formId: entity.formId,
    fieldKey: entity.fieldKey,
    ...contentOf(entity)!,
    version: entity.version,
    updatedAt: entity.updatedAt,
  };
}

function contentOf(entity: FormLayoutOverride | null | undefined): FormLayoutRowContent | null {
  if (entity === null || entity === undefined) return null;
  return {
    labels: entity.labels ?? null,
    helps: entity.helps ?? null,
    placeholders: entity.placeholders ?? null,
    section: entity.section ?? null,
    before: entity.before ?? null,
    after: entity.after ?? null,
    hidden: entity.hidden,
    readOnly: entity.readOnly,
  };
}

/** The content one input asks for; `null` when it sets nothing, which deletes the row. */
function contentFromInput(input: FormLayoutFieldInput): FormLayoutRowContent | null {
  const text = (value: Partial<Record<string, string>> | undefined): Record<string, string> | null =>
    value === undefined ? null : (Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => entry[1] !== undefined)) as Record<string, string>);
  const position = input.position;
  const content: FormLayoutRowContent = {
    labels: text(input.labels),
    helps: text(input.helps),
    placeholders: text(input.placeholders),
    section: position?.section ?? null,
    before: position?.before ?? null,
    after: position?.after ?? null,
    hidden: input.hidden === true,
    readOnly: input.readOnly === true,
  };
  return kindsOf(content).length === 0 ? null : content;
}

function kindsOf(content: FormLayoutRowContent): OperatorKind[] {
  const set: OperatorKind[] = [];
  if (content.labels !== null) set.push('label');
  if (content.helps !== null) set.push('help');
  if (content.placeholders !== null) set.push('placeholder');
  if (content.section !== null || content.before !== null || content.after !== null) set.push('position');
  if (content.hidden) set.push('hidden');
  if (content.readOnly) set.push('readOnly');
  return OPERATOR_KINDS.filter((kind) => set.includes(kind));
}

const sameContent = (a: FormLayoutRowContent | null, b: FormLayoutRowContent | null): boolean =>
  JSON.stringify(a === null ? null : normalised(a)) === JSON.stringify(b === null ? null : normalised(b));

function normalised(content: FormLayoutRowContent): Record<string, unknown> {
  const sorted = (value: Readonly<Record<string, string>> | null) =>
    value === null ? null : Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { ...content, labels: sorted(content.labels), helps: sorted(content.helps), placeholders: sorted(content.placeholders) };
}

/** The allowlist of a row's audit state: names, `version` and kinds — never text. */
export const FORM_LAYOUT_AUDIT_KEYS = ['fieldKey', 'version', 'kinds', 'section', 'before', 'after'] as const;

function auditRow(fieldKey: string, version: number, content: FormLayoutRowContent): Record<string, unknown> {
  return { fieldKey, version, kinds: kindsOf(content), section: content.section, before: content.before, after: content.after };
}

/** A pg unique violation of the (form, key) constraint, on the error or on what it wraps. */
export function isLayoutKeyTaken(err: unknown): boolean {
  const seen = new Set<unknown>();
  const queue: unknown[] = [err];
  while (queue.length > 0) {
    const candidate = queue.shift();
    if (candidate === null || typeof candidate !== 'object' || seen.has(candidate)) continue;
    seen.add(candidate);
    const { code, constraint, cause, previous } = candidate as { code?: unknown; constraint?: unknown; cause?: unknown; previous?: unknown };
    if (code === '23505' && constraint === FORM_LAYOUT_OVERRIDE_UNIQUE) return true;
    queue.push(cause, previous);
  }
  return false;
}

export function versionConflict(keys: readonly string[]): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.FORM_LAYOUT_VERSION_CONFLICT,
    'The form layout changed since it was read. Reload it and apply the change again.',
    { keys: [...keys] },
  );
}

/** Flush, answering a concurrent first write of the same (form, key) as a version conflict. */
async function flush(em: EntityManager, keys: readonly string[]): Promise<void> {
  try {
    await em.flush();
  } catch (err) {
    if (isLayoutKeyTaken(err)) throw versionConflict(keys);
    throw err;
  }
}

/** Write `content` as the row of (form, key): create, update or delete. Answers the entity left, or `null`. */
function write(em: EntityManager, formId: string, fieldKey: string, existing: FormLayoutOverride | undefined, content: FormLayoutRowContent | null): FormLayoutOverride | null {
  if (content === null) {
    if (existing !== undefined) em.remove(existing);
    return null;
  }
  const entity = existing ?? em.create(FormLayoutOverride, { formId, fieldKey, version: 0 });
  entity.labels = content.labels === null ? null : { ...content.labels };
  entity.helps = content.helps === null ? null : { ...content.helps };
  entity.placeholders = content.placeholders === null ? null : { ...content.placeholders };
  entity.section = content.section;
  entity.before = content.before;
  entity.after = content.after;
  entity.hidden = content.hidden;
  entity.readOnly = content.readOnly;
  entity.version += 1;
  entity.updatedAt = new Date();
  return entity;
}

async function lockRows(em: EntityManager, formId: string, keys?: readonly string[]): Promise<Map<string, FormLayoutOverride>> {
  const rows = await em.find(
    FormLayoutOverride,
    keys === undefined ? { formId } : { formId, fieldKey: { $in: [...keys] } },
    { lockMode: LockMode.PESSIMISTIC_WRITE, orderBy: { fieldKey: 'asc' } },
  );
  return new Map(rows.map((row) => [row.fieldKey, row]));
}

async function rowsOf(em: EntityManager, formId: string): Promise<FormLayoutOverrideRow[]> {
  return (await em.find(FormLayoutOverride, { formId }, { orderBy: { fieldKey: 'asc' } })).map(toRow);
}

interface Change {
  readonly key: string;
  readonly before: FormLayoutRowContent | null;
  readonly beforeVersion: number;
  readonly after: FormLayoutRowContent | null;
  readonly afterVersion: number;
}

function outcome(formId: string, changes: readonly Change[], rows: FormLayoutOverrideRow[]) {
  const revert: RevertRecord[] = changes.map((change) => ({
    recordId: change.key,
    before: { content: change.before },
    after: { version: change.afterVersion },
  }));
  const result: FormLayoutWriteResult = { formId, rows, revert };
  if (changes.length === 0) return { result, skipAudit: true };
  return {
    result,
    before: {
      formId,
      rows: changes.filter((c) => c.before !== null).map((c) => auditRow(c.key, c.beforeVersion, c.before!)),
    },
    after: {
      formId,
      changedKeys: changes.map((c) => c.key),
      rows: changes.filter((c) => c.after !== null).map((c) => auditRow(c.key, c.afterVersion, c.after!)),
    },
  };
}

/**
 * `custom_fields.form_layout.set`: §2's validation inside the Command, then
 * each field's row written to exactly what the field asks for. A field whose
 * row is already that leaves it — and its `version` — as it is; a field that
 * sets nothing deletes its row.
 */
export function setFormLayoutCommand(registry: FormLayoutRegistry, formId: string, fields: readonly FormLayoutFieldInput[]): Command<FormLayoutWriteResult> {
  return {
    action: FORM_LAYOUT_ACTIONS.set,
    objectType: OBJECT_TYPE,
    objectId: formId,
    run: async ({ em }) => {
      const refused = registry.validateLayout(formId, fields);
      if (refused.length > 0) {
        throw new HttpError(
          422,
          ERROR_CODES.FORM_LAYOUT_OVERRIDE_INVALID,
          'The form layout sets something this form does not admit.',
          refused as unknown as Record<string, unknown>,
        );
      }
      const keys = fields.map((field) => field.key);
      const existing = await lockRows(em, formId, keys);
      const stale = fields.filter((field) => (existing.get(field.key)?.version ?? 0) !== field.version).map((field) => field.key);
      if (stale.length > 0) throw versionConflict(stale);

      const changes: Change[] = [];
      for (const field of fields) {
        const row = existing.get(field.key);
        const before = contentOf(row);
        const after = contentFromInput(field);
        if (sameContent(before, after)) continue;
        // Read before `write`, which bumps the entity's version in place.
        const beforeVersion = row?.version ?? 0;
        const written = write(em, formId, field.key, row, after);
        changes.push({ key: field.key, before, beforeVersion, after, afterVersion: written?.version ?? 0 });
      }
      await flush(em, keys);
      return outcome(formId, changes, await rowsOf(em, formId));
    },
  };
}

/** `custom_fields.form_layout.reset`: delete the operator rows of `keys`, or of the whole form. Code and core values return. */
export function resetFormLayoutCommand(formId: string, keys?: readonly string[]): Command<FormLayoutWriteResult> {
  return {
    action: FORM_LAYOUT_ACTIONS.reset,
    objectType: OBJECT_TYPE,
    objectId: formId,
    run: async ({ em }) => {
      const existing = await lockRows(em, formId, keys);
      const changes: Change[] = [];
      for (const row of existing.values()) {
        changes.push({ key: row.fieldKey, before: contentOf(row), beforeVersion: row.version, after: null, afterVersion: 0 });
        em.remove(row);
      }
      await flush(em, []);
      const answered = outcome(formId, changes, await rowsOf(em, formId));
      // `reset`'s after-state is `null` (`operator-form-layout.md` §5): the rows are gone.
      return 'skipAudit' in answered ? answered : { ...answered, after: null };
    },
  };
}

/**
 * `custom_fields.form_layout.rekey` (FR-099): rewrite each row of one form
 * from a live deprecated alias to its key, by the system actor at boot.
 * Idempotent: a row already rewritten, or one whose live key has a row, is
 * left as it is, and a pass that changes nothing records nothing. Not
 * reversible; the audit state is the `{ from, to }` keys only.
 */
export function rekeyFormLayoutCommand(formId: string, rekeys: readonly FormLayoutRekey[]): Command<{ readonly formId: string; readonly rekeyed: FormLayoutRekey[] }> {
  return {
    action: FORM_LAYOUT_ACTIONS.rekey,
    objectType: OBJECT_TYPE,
    objectId: formId,
    run: async ({ em }) => {
      const ofForm = rekeys.filter((rekey) => rekey.formId === formId);
      const existing = await lockRows(em, formId, ofForm.flatMap((rekey) => [rekey.from, rekey.to]));
      const rekeyed: FormLayoutRekey[] = [];
      for (const rekey of ofForm) {
        const row = existing.get(rekey.from);
        if (row === undefined || existing.has(rekey.to)) continue;
        row.fieldKey = rekey.to;
        row.version += 1;
        row.updatedAt = new Date();
        existing.delete(rekey.from);
        existing.set(rekey.to, row);
        rekeyed.push(rekey);
      }
      await flush(em, rekeyed.map((rekey) => rekey.to));
      const result = { formId, rekeyed };
      if (rekeyed.length === 0) return { result, skipAudit: true };
      return { result, after: { formId, rekeyed: rekeyed.map(({ from, to }) => ({ from, to })) } };
    },
  };
}

/** What `custom_fields.form_layout.undo` answers. */
export interface FormLayoutUndoResult extends UndoResult {
  readonly formId: string;
  readonly rows: FormLayoutOverrideRow[];
}

/**
 * `custom_fields.form_layout.undo`: restore each row of a `set` or `reset` to
 * its content before, while its `version` is still the one that write left;
 * a row changed since is refused and reported (`changed_since_operation`),
 * never overwritten — all-or-nothing per row (FR-093, feature 054).
 */
export function undoFormLayoutCommand(formId: string, revert: readonly RevertRecord[]): Command<FormLayoutUndoResult> {
  return {
    action: FORM_LAYOUT_ACTIONS.undo,
    objectType: OBJECT_TYPE,
    objectId: formId,
    run: async ({ em }) => {
      const existing = await lockRows(em, formId, revert.map((record) => record.recordId));
      const changes: Change[] = [];
      const undone = await applyUndo(em, revert, {
        readCurrent: async (_em, record) => {
          const row = existing.get(record.recordId);
          return { version: row?.version ?? 0, content: contentOf(row) };
        },
        matchesBefore: (current, record) => sameContent(current['content'] as FormLayoutRowContent | null, record.before['content'] as FormLayoutRowContent | null),
        equals: (current, expected) => current['version'] === expected['version'],
        restore: async (_em, record) => {
          const row = existing.get(record.recordId);
          const content = record.before['content'] as FormLayoutRowContent | null;
          const before = contentOf(row);
          const beforeVersion = row?.version ?? 0;
          const written = write(em, formId, record.recordId, row, content);
          changes.push({ key: record.recordId, before, beforeVersion, after: content, afterVersion: written?.version ?? 0 });
        },
      });
      await flush(em, changes.map((change) => change.key));
      const answered = outcome(formId, changes, await rowsOf(em, formId));
      const result: FormLayoutUndoResult = { ...undone, formId, rows: answered.result.rows };
      return 'skipAudit' in answered ? { result, skipAudit: true } : { result, before: answered.before, after: answered.after };
    },
  };
}
