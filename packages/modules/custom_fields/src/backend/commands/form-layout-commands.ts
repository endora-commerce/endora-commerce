import { randomUUID } from 'crypto';
import { LockMode } from '@mikro-orm/core';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  OPERATOR_KINDS,
  type FormLayoutFieldInput,
  type FormLayoutOverrideRow,
  type FormLayoutUndoResponse,
  type OperatorKind,
} from '@endora-commerce/contracts';
import { applyUndo, type Command, type CommandActor, type RevertRecord } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import type { FormLayoutRegistry, FormLayoutRekey } from '@endora-commerce/platform/kernel';
import { FormLayoutOperation } from '../entities/form-layout-operation.entity.js';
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
 * - `custom_fields.form_layout.undo` — the undo of one `set` or `reset`, by
 *   its `operationId`, all-or-nothing per row (D-300.43).
 *
 * None is hookable: they change configuration, not a domain record.
 *
 * **Versions come from one sequence** (`custom_field_form_layout_version_seq`):
 * every write of a row takes the next value, so a version is never reused —
 * not even by a row deleted and created again — and `0` means "no row". A
 * screen holding an old version therefore always gets `409`, and an undo
 * never mistakes a newer row for the one its operation wrote. Revert records
 * are keyed by the row's `id`, which survives `rekey` and is new for a
 * recreated row (D-300.43).
 *
 * **Audit state records values** (D-300.42; `specs/conventions/audit-state.md`
 * §5, the table being platform-global configuration): per changed row its
 * texts, position, `hidden`, `readOnly` and `version`, plus the
 * `operationId`. `rekey` records keys only. What undo restores is the
 * operation row the same Command wrote, never the audit entry (§4) and never a
 * client's input.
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

/** What `set` and `reset` answer: the form's rows after the write, and the operation that undoes it (`null`: nothing changed). */
export interface FormLayoutWriteResult {
  readonly formId: string;
  readonly operationId: string | null;
  readonly rows: FormLayoutOverrideRow[];
}

/** The sequence every row version is taken from (see the module header). */
export const FORM_LAYOUT_VERSION_SEQUENCE = 'custom_field_form_layout_version_seq';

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

/** The content one input asks for, a language left empty not stored; `null` when it sets nothing, which deletes the row. */
function contentFromInput(input: FormLayoutFieldInput): FormLayoutRowContent | null {
  const text = (value: Partial<Record<string, string>> | undefined): Record<string, string> | null =>
    value === undefined ? null : Object.fromEntries(Object.entries(value).filter((entry): entry is [string, string] => (entry[1] ?? '').trim() !== ''));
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

/**
 * One content in one key order. A stored revert record comes back from
 * `jsonb`, which keeps its own key order, so a comparison never trusts the
 * order an object arrived in.
 */
function normalised(content: FormLayoutRowContent): unknown[] {
  const sorted = (value: Readonly<Record<string, string>> | null | undefined) =>
    value === null || value === undefined ? null : Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return [
    sorted(content.labels),
    sorted(content.helps),
    sorted(content.placeholders),
    content.section ?? null,
    content.before ?? null,
    content.after ?? null,
    content.hidden === true,
    content.readOnly === true,
  ];
}

/** The members of a row's audit state (D-300.42). */
export const FORM_LAYOUT_AUDIT_KEYS = ['fieldKey', 'labels', 'helps', 'placeholders', 'section', 'before', 'after', 'hidden', 'readOnly', 'version'] as const;

function auditRow(fieldKey: string, version: number, content: FormLayoutRowContent): Record<string, unknown> {
  return {
    fieldKey,
    labels: content.labels,
    helps: content.helps,
    placeholders: content.placeholders,
    section: content.section,
    before: content.before,
    after: content.after,
    hidden: content.hidden,
    readOnly: content.readOnly,
    version,
  };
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

async function nextVersion(em: EntityManager): Promise<number> {
  const [row] = await em.execute<{ v: string | number }[]>(`select nextval('${FORM_LAYOUT_VERSION_SEQUENCE}') as v`);
  return Number(row!.v);
}

/** Write `content` as the row of (form, key): create, update or delete, at a fresh version. Answers the entity left, or `null`. */
async function write(
  em: EntityManager,
  formId: string,
  fieldKey: string,
  existing: FormLayoutOverride | undefined,
  content: FormLayoutRowContent | null,
  id?: string,
): Promise<FormLayoutOverride | null> {
  if (content === null) {
    if (existing !== undefined) em.remove(existing);
    return null;
  }
  const entity = existing ?? em.create(FormLayoutOverride, { ...(id === undefined ? {} : { id }), formId, fieldKey, version: 0 });
  entity.labels = content.labels === null ? null : { ...content.labels };
  entity.helps = content.helps === null ? null : { ...content.helps };
  entity.placeholders = content.placeholders === null ? null : { ...content.placeholders };
  entity.section = content.section;
  entity.before = content.before;
  entity.after = content.after;
  entity.hidden = content.hidden;
  entity.readOnly = content.readOnly;
  entity.version = await nextVersion(em);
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
  /** The row's id: kept by an update, new for a created row, the deleted row's for a delete. */
  readonly id: string;
  readonly key: string;
  readonly before: FormLayoutRowContent | null;
  readonly beforeVersion: number;
  readonly after: FormLayoutRowContent | null;
  readonly afterVersion: number;
}

/** A row's state in an operation's revert record (D-300.43): `null` where there was no row. */
export interface FormLayoutRowState {
  readonly fieldKey: string;
  readonly version: number;
  readonly content: FormLayoutRowContent;
}

/** One revert record as `custom_field_form_layout_operations.revert_state` stores it: keyed by the row's id. */
export interface FormLayoutRevertRecord {
  readonly recordId: string;
  readonly before: FormLayoutRowState | null;
  readonly after: FormLayoutRowState | null;
}

const stateOf = (key: string, version: number, content: FormLayoutRowContent | null): FormLayoutRowState | null =>
  content === null ? null : { fieldKey: key, version, content };

/** The operation row of a changing `set` or `reset`, written in the same Command (D-300.43). */
function operationOf(em: EntityManager, formId: string, action: 'set' | 'reset', changes: readonly Change[], actor: CommandActor): FormLayoutOperation {
  const revertState: FormLayoutRevertRecord[] = changes.map((change) => ({
    recordId: change.id,
    before: stateOf(change.key, change.beforeVersion, change.before),
    after: stateOf(change.key, change.afterVersion, change.after),
  }));
  return em.create(FormLayoutOperation, { formId, action, revertState, requestedByAdminUserId: actor.actorAdminUserId });
}

const rowsBefore = (changes: readonly Change[]) => changes.filter((c) => c.before !== null).map((c) => auditRow(c.key, c.beforeVersion, c.before!));
const rowsAfter = (changes: readonly Change[]) => changes.filter((c) => c.after !== null).map((c) => auditRow(c.key, c.afterVersion, c.after!));

/**
 * `custom_fields.form_layout.set`: §2's validation inside the Command, then
 * each field's row written to exactly what the field asks for (D-300.44). A
 * field whose row is already that leaves it — and its `version` — as it is; a
 * field that sets nothing deletes its row. A run that changes a row writes one
 * operation; one that changes none records nothing.
 */
export function setFormLayoutCommand(registry: FormLayoutRegistry, formId: string, fields: readonly FormLayoutFieldInput[]): Command<FormLayoutWriteResult> {
  return {
    action: FORM_LAYOUT_ACTIONS.set,
    objectType: OBJECT_TYPE,
    objectId: formId,
    run: async ({ em, actor }) => {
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
        // Read before `write`, which gives the entity its new version in place.
        const beforeVersion = row?.version ?? 0;
        const written = await write(em, formId, field.key, row, after);
        changes.push({ id: (written ?? row)!.id, key: field.key, before, beforeVersion, after, afterVersion: written?.version ?? 0 });
      }
      if (changes.length === 0) return { result: { formId, operationId: null, rows: await rowsOf(em, formId) }, skipAudit: true };
      const operation = operationOf(em, formId, 'set', changes, actor);
      await flush(em, keys);
      return {
        result: { formId, operationId: operation.id, rows: await rowsOf(em, formId) },
        before: { formId, operationId: operation.id, rows: rowsBefore(changes) },
        after: { formId, operationId: operation.id, changedKeys: changes.map((c) => c.key), rows: rowsAfter(changes) },
      };
    },
  };
}

/** `custom_fields.form_layout.reset`: delete the operator rows of `keys`, or of the whole form. Code and core values return. */
export function resetFormLayoutCommand(formId: string, keys?: readonly string[]): Command<FormLayoutWriteResult> {
  return {
    action: FORM_LAYOUT_ACTIONS.reset,
    objectType: OBJECT_TYPE,
    objectId: formId,
    run: async ({ em, actor }) => {
      const existing = await lockRows(em, formId, keys);
      const changes: Change[] = [];
      for (const row of existing.values()) {
        changes.push({ id: row.id, key: row.fieldKey, before: contentOf(row), beforeVersion: row.version, after: null, afterVersion: 0 });
        em.remove(row);
      }
      if (changes.length === 0) return { result: { formId, operationId: null, rows: await rowsOf(em, formId) }, skipAudit: true };
      const operation = operationOf(em, formId, 'reset', changes, actor);
      await flush(em, []);
      // `reset`'s after-state is `null` (`operator-form-layout.md` §5): the rows are gone.
      return {
        result: { formId, operationId: operation.id, rows: await rowsOf(em, formId) },
        before: { formId, operationId: operation.id, rows: rowsBefore(changes) },
        after: null,
      };
    },
  };
}

/**
 * `custom_fields.form_layout.rekey` (FR-099): rewrite each row of one form
 * from a live deprecated alias to its key, by the system actor at boot.
 * Idempotent: a row already rewritten, or one whose live key has a row (which
 * wins, D-300.47), is left as it is, and a pass that changes nothing records
 * nothing. Not reversible; the audit state is the `{ from, to }` keys only.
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
        row.version = await nextVersion(em);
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

/** What `custom_fields.form_layout.undo` answers: the route's body, the form it wrote, and that form's rows. */
export interface FormLayoutUndoResult extends FormLayoutUndoResponse {
  readonly formId: string;
  readonly rows: FormLayoutOverrideRow[];
}

type UndoConflict = FormLayoutUndoResponse['conflicts'][number];
type UndoStatus = FormLayoutUndoResponse['undoStatus'];

/** The `set` input that would write `content` — so a restore is judged as a write is. */
function inputOf(key: string, content: FormLayoutRowContent): FormLayoutFieldInput {
  const positioned = content.section !== null || content.before !== null || content.after !== null;
  return {
    key,
    version: 0,
    ...(content.labels === null ? {} : { labels: { ...content.labels } }),
    ...(content.helps === null ? {} : { helps: { ...content.helps } }),
    ...(content.placeholders === null ? {} : { placeholders: { ...content.placeholders } }),
    ...(positioned
      ? {
          position: {
            ...(content.section === null ? {} : { section: content.section }),
            ...(content.before === null ? {} : { before: content.before }),
            ...(content.after === null ? {} : { after: content.after }),
          },
        }
      : {}),
    ...(content.hidden ? { hidden: true } : {}),
    ...(content.readOnly ? { readOnly: true } : {}),
  };
}

export function alreadyReverted(operationId: string): HttpError {
  return new HttpError(409, ERROR_CODES.FORM_LAYOUT_OPERATION_ALREADY_REVERTED, 'This form layout change has already been undone.', { operationId });
}

const sameState = (row: FormLayoutOverride | undefined, state: FormLayoutRowState): boolean =>
  row !== undefined && row.fieldKey === state.fieldKey && Number(row.version) === Number(state.version) && sameContent(contentOf(row), state.content);

/**
 * `custom_fields.form_layout.undo(operationId)` (D-300.43, FR-093,
 * `operator-form-layout.md` §1): restore each row of one `set` or `reset` to
 * its state before, from the operation row that Command wrote, loaded under a
 * lock, through `applyUndo`.
 *
 * - Each row is read **by its id** and restored only while it still equals the
 *   operation's `after` — key, `version` and content. A row edited, recreated
 *   (a new id), or moved by `rekey` since is `changed_since_operation`; one
 *   gone is `missing`. Never overwritten: all-or-nothing per row.
 * - A row the operation deleted is re-inserted with its own id only while no
 *   other row holds its (form, key); otherwise `changed_since_operation`.
 * - The content it would restore is judged by `set`'s validation against the
 *   form as it is now; a failure is `no-longer-valid` and nothing is written.
 *   A form no module declares is not judged: its rows are ignored anyway.
 * - A `partially_reverted` operation may be undone again, and only its rows
 *   still in conflict are retried; a `reverted` one is `409
 *   FORM_LAYOUT_OPERATION_ALREADY_REVERTED`, recording nothing.
 *
 * Not reversible itself. Audited with the restored rows' values before and
 * after, the `operationId` and the conflicts.
 */
export function undoFormLayoutCommand(registry: FormLayoutRegistry, operationId: string): Command<FormLayoutUndoResult> {
  return {
    action: FORM_LAYOUT_ACTIONS.undo,
    // The form is the operation's, read under the lock: the entry names the operation.
    objectType: 'admin_form_layout_operation',
    objectId: operationId,
    run: async ({ em }) => {
      const operation = await em.findOne(FormLayoutOperation, { id: operationId }, { lockMode: LockMode.PESSIMISTIC_WRITE });
      if (operation === null) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'No such form layout operation.');
      if (operation.undoStatus === 'reverted') throw alreadyReverted(operationId);
      const formId = operation.formId;
      const records = operation.revertState as FormLayoutRevertRecord[];
      const keyOf = (record: FormLayoutRevertRecord): string => (record.after ?? record.before)!.fieldKey;

      const byId = new Map(
        (await em.find(FormLayoutOverride, { id: { $in: records.map((record) => record.recordId) } }, { lockMode: LockMode.PESSIMISTIC_WRITE })).map((row) => [row.id, row]),
      );
      const bySlot = await lockRows(em, formId, records.map(keyOf));
      const slotTakenByAnother = (record: FormLayoutRevertRecord): boolean => {
        const holder = bySlot.get(keyOf(record));
        return holder !== undefined && holder.id !== record.recordId;
      };
      /** At its state before: the row is as it was, or — where there was none — gone with its slot free. */
      const atBefore = (record: FormLayoutRevertRecord): boolean => {
        const row = byId.get(record.recordId);
        if (record.before === null) return row === undefined && !slotTakenByAnother(record);
        return row !== undefined && row.fieldKey === record.before.fieldKey && sameContent(contentOf(row), record.before.content);
      };
      /** At the state the operation left: the restore is due. */
      const atAfter = (record: FormLayoutRevertRecord): boolean => {
        const row = byId.get(record.recordId);
        return record.after === null ? row === undefined : sameState(row, record.after);
      };

      // What applyUndo cannot see: a slot a newer row took, and a restore `set` would refuse today.
      const declared = registry.layoutForm(formId, []) !== undefined;
      const refused: UndoConflict[] = [];
      const candidates = records.filter((record) => {
        if (atBefore(record) || !atAfter(record) || record.before === null) return true;
        if (record.after === null && slotTakenByAnother(record)) {
          refused.push({ recordId: record.recordId, fieldKey: record.before.fieldKey, reason: 'changed_since_operation' });
          return false;
        }
        if (declared && registry.validateLayout(formId, [inputOf(record.before.fieldKey, record.before.content)]).length > 0) {
          refused.push({ recordId: record.recordId, fieldKey: record.before.fieldKey, reason: 'no-longer-valid' });
          return false;
        }
        return true;
      });

      const changes: Change[] = [];
      const wrapped: RevertRecord[] = candidates.map((record) => ({ recordId: record.recordId, before: { record }, after: { record } }));
      const recordOf = (wrapper: RevertRecord) => wrapper.before['record'] as FormLayoutRevertRecord;
      const undone = await applyUndo(em, wrapped, {
        // Never `null` but for a row that should be there and is not (`missing`); the predicates below read the record.
        readCurrent: async (_em, wrapper) => {
          const record = recordOf(wrapper);
          const row = byId.get(record.recordId);
          return row === undefined && record.after !== null && record.before !== null ? null : { at: 'read' };
        },
        matchesBefore: (_current, wrapper) => atBefore(recordOf(wrapper)),
        equals: (_current, expected) => atAfter(expected['record'] as FormLayoutRevertRecord),
        restore: async (_em, wrapper) => {
          const record = recordOf(wrapper);
          const row = byId.get(record.recordId);
          const before = contentOf(row);
          const beforeVersion = row?.version ?? 0;
          const target = record.before;
          const key = target?.fieldKey ?? keyOf(record);
          const written = await write(em, formId, key, row, target?.content ?? null, record.recordId);
          changes.push({ id: record.recordId, key, before, beforeVersion, after: target?.content ?? null, afterVersion: written?.version ?? 0 });
        },
      });
      const conflicts: UndoConflict[] = [
        ...undone.conflicts.map((conflict) => {
          const record = records.find((candidate) => candidate.recordId === conflict.recordId)!;
          return { recordId: conflict.recordId, fieldKey: (record.before ?? record.after)!.fieldKey, reason: conflict.reason };
        }),
        ...refused,
      ];
      const undoStatus: UndoStatus = conflicts.length === 0 ? 'reverted' : undone.reverted.length === 0 ? 'none' : 'partially_reverted';
      operation.undoStatus = undoStatus === 'none' && operation.undoStatus === 'partially_reverted' ? 'partially_reverted' : undoStatus;
      // The undo's time and action are those of an attempt that restored a row; one that
      // restored nothing — every row a conflict, or a retry with nothing left to do — keeps them.
      if (changes.length > 0) {
        operation.undoneAt = new Date();
        operation.undoOperationId = randomUUID();
      }
      const undoOperationId = operation.undoOperationId;
      await flush(em, changes.map((change) => change.key));
      const result: FormLayoutUndoResult = { operationId, formId, undoStatus: operation.undoStatus, reverted: [...undone.reverted], conflicts, rows: await rowsOf(em, formId) };
      return {
        result,
        before: { formId, operationId, rows: rowsBefore(changes) },
        after: { formId, operationId, undoOperationId, undoStatus: operation.undoStatus, rows: rowsAfter(changes), conflicts },
      };
    },
  };
}
