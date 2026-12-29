import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, defineAdminForm, defineFieldSet, PRESENTATION_OVERRIDES, type FieldOverride, type ModuleOrigin } from '@endora-commerce/contracts';
import type { AuditState, Command, CommandActor, CommandOutcome } from '@endora-commerce/platform/commands';
import { sealedFormRegistry, type SealedFormRegistry } from '@endora-commerce/test-kit/forms';
import { FORM_LAYOUT_OVERRIDE_UNIQUE, FormLayoutOverride } from '../entities/form-layout-override.entity.js';
import { FormLayoutOperation } from '../entities/form-layout-operation.entity.js';
import { HttpError } from '@endora-commerce/platform/http';
import {
  FORM_LAYOUT_ACTIONS,
  FORM_LAYOUT_AUDIT_KEYS,
  rekeyFormLayoutCommand,
  resetFormLayoutCommand,
  setFormLayoutCommand,
  undoFormLayoutCommand,
} from './form-layout-commands.js';

/**
 * `specs/193-admin-form-extensions/` WP-L1 T056, T057, T089, T116 – T118 (FR-091 – FR-093,
 * FR-099, D-300.12, D-300.42 – D-300.47; `contracts/operator-form-layout.md` §1, §2, §5): the operator
 * layout's Commands over an in-memory table and a bus that rolls a throw back
 * and records one entry unless the Command answers `skipAudit`. The database's
 * own half — the row lock and the named unique key — is the contract test's
 * (`backend/test/contract/custom_fields/form-layout.contract.test.ts`).
 */
/** `noteAccepts` lets a test narrow what `note` invites after a row was written. */
const widget = (noteAccepts: readonly ('label' | 'help')[] = ['label']) =>
  defineFieldSet({
    id: 'widget',
    ownerModuleId: 'widgets',
    fields: [
      { key: 'name', type: 'string', required: true, bounds: { maxLength: 100 }, accepts: ['label', 'help', 'placeholder', 'position', 'readOnly'] },
      { key: 'code', type: 'string', required: false, accepts: [...PRESENTATION_OVERRIDES], deprecatedAliases: [{ key: 'sku', since: '0.113.0' }] },
      { key: 'kind', type: 'enum', options: ['a', 'b'], required: false, accepts: [...PRESENTATION_OVERRIDES] },
      { key: 'note', type: 'string', required: false, accepts: noteAccepts },
    ],
  });
const WIDGET_CREATE = defineAdminForm({ id: 'widget.create', fieldSet: 'widget', mode: 'create', sections: [{ key: 'main', keys: ['name', 'code'] }, { key: 'more', keys: ['kind', 'note'] }] });
const WIDGET_EDIT = defineAdminForm({ id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['name', 'code', 'kind', 'note'] }] });

const ORIGINS: Record<string, ModuleOrigin> = { widgets: 'core', acme: 'deployment', acme_erp: 'deployment', custom_fields: 'core' };

/** A sealed registry over the widget forms; `acme` hides `kind` on the create form and makes `code` read-only. */
function widgetRegistry(present: Set<string> = new Set(Object.keys(ORIGINS)), noteAccepts?: readonly ('label' | 'help')[]): SealedFormRegistry {
  const override = (value: Omit<FieldOverride, 'reason'>) => ({ moduleId: 'acme', override: { reason: 'Because.', ...value } as FieldOverride });
  return sealedFormRegistry({
    fieldSets: [{ moduleId: 'widgets', set: widget(noteAccepts) }],
    adminForms: [
      { moduleId: 'widgets', form: WIDGET_CREATE },
      { moduleId: 'widgets', form: WIDGET_EDIT },
    ],
    formOverrides: [override({ target: 'widget.kind', hidden: true, forms: ['widget.create'] }), override({ target: 'widget.code', readOnly: true })],
    origins: ORIGINS,
    moduleDependencies: { acme: ['widgets'], acme_erp: ['widgets'] },
    isPresent: (id) => present.has(id),
    presenceVersion: () => present.size,
  });
}

type Row = FormLayoutOverride;
type Op = FormLayoutOperation;

const UNIQUE_VIOLATION = () =>
  Object.assign(new Error(`duplicate key value violates unique constraint "${FORM_LAYOUT_OVERRIDE_UNIQUE}"`), { code: '23505', constraint: FORM_LAYOUT_OVERRIDE_UNIQUE });

/**
 * The two tables and the version sequence, in memory: committed rows, plus
 * what the open transaction created and removed. `nextval` is not
 * transactional, as in Postgres: a rolled-back write still spends a version.
 */
class FakeLayoutEm {
  rows: Row[] = [];
  operations: Op[] = [];
  sequence = 0;
  #ids = 0;
  #created: Row[] = [];
  #createdOps: Op[] = [];
  #removed = new Set<Row>();
  /** Called at flush, before the unique key is checked: lets a test land a concurrent write. */
  beforeFlush: (() => void) | undefined;

  async execute(sql: string): Promise<{ v: string }[]> {
    if (!sql.includes('nextval')) throw new Error(`unexpected SQL: ${sql}`);
    this.sequence += 1;
    return [{ v: String(this.sequence) }];
  }

  async find(entity: unknown, where: { id?: { $in: string[] }; formId?: string; fieldKey?: string | { $in: string[] } }): Promise<Row[]> {
    if (entity !== FormLayoutOverride) throw new Error('unexpected entity');
    const keys = where.fieldKey === undefined ? undefined : typeof where.fieldKey === 'string' ? [where.fieldKey] : where.fieldKey.$in;
    return this.rows
      .filter(
        (row) =>
          (where.id === undefined || where.id.$in.includes(row.id)) &&
          (where.formId === undefined || row.formId === where.formId) &&
          (keys === undefined || keys.includes(row.fieldKey)),
      )
      .sort((a, b) => (a.formId + '\0' + a.fieldKey < b.formId + '\0' + b.fieldKey ? -1 : 1));
  }

  async findOne(entity: unknown, where: { id: string }): Promise<Op | null> {
    if (entity !== FormLayoutOperation) throw new Error('unexpected entity');
    return this.operations.find((op) => op.id === where.id) ?? null;
  }

  rowOf(formId: string, fieldKey: string): Row | undefined {
    return this.rows.find((row) => row.formId === formId && row.fieldKey === fieldKey);
  }

  create(entity: unknown, data: Record<string, unknown>): Row | Op {
    if (entity === FormLayoutOperation) {
      const op = Object.assign(Object.create(FormLayoutOperation.prototype) as Op, {
        id: `op-${String(this.operations.length + this.#createdOps.length + 1)}`,
        undoStatus: 'none',
        undoneAt: null,
        undoOperationId: null,
        requestedByAdminUserId: null,
        createdAt: new Date(),
        ...data,
      });
      this.#createdOps.push(op);
      return op;
    }
    const row = Object.assign(Object.create(FormLayoutOverride.prototype) as Row, {
      id: `row-${String((this.#ids += 1))}`,
      labels: null,
      helps: null,
      placeholders: null,
      section: null,
      before: null,
      after: null,
      hidden: false,
      readOnly: false,
      version: 0,
      updatedAt: new Date(),
      ...data,
    });
    this.#created.push(row);
    return row;
  }

  remove(row: Row): void {
    this.#removed.add(row);
  }

  async flush(): Promise<void> {
    this.beforeFlush?.();
    const next = [...this.rows.filter((row) => !this.#removed.has(row)), ...this.#created];
    const seen = new Set<string>();
    for (const row of next) {
      const key = `${row.formId}\0${row.fieldKey}`;
      if (seen.has(key)) throw UNIQUE_VIOLATION();
      seen.add(key);
    }
    this.rows = next;
    this.operations = [...this.operations, ...this.#createdOps];
    this.#created = [];
    this.#createdOps = [];
    this.#removed.clear();
  }

  /** Open a transaction: what a throw must leave as it was. */
  snapshot(): () => void {
    const saved = this.rows.map((row) =>
      Object.assign(Object.create(FormLayoutOverride.prototype) as Row, row, {
        labels: row.labels && { ...row.labels },
        helps: row.helps && { ...row.helps },
        placeholders: row.placeholders && { ...row.placeholders },
      }),
    );
    const savedOps = this.operations.map((op) => Object.assign(Object.create(FormLayoutOperation.prototype) as Op, op));
    return () => {
      this.rows = saved;
      this.operations = savedOps;
      this.#created = [];
      this.#createdOps = [];
      this.#removed.clear();
    };
  }

  versionOf(formId: string, fieldKey: string): number {
    return this.rows.find((row) => row.formId === formId && row.fieldKey === fieldKey)?.version ?? 0;
  }

  asEm(): EntityManager {
    return this as unknown as EntityManager;
  }
}

interface RecordedEntry {
  readonly action: string;
  readonly objectId: string;
  readonly actor: CommandActor;
  readonly stateBefore: AuditState;
  readonly stateAfter: AuditState;
}

const SYSTEM: CommandActor = { actorAdminUserId: null, impersonatedCustomerAccountId: null, actorCustomerAccountId: null, kind: 'system' };
const ADMIN: CommandActor = { actorAdminUserId: 'admin-1', impersonatedCustomerAccountId: null, actorCustomerAccountId: null, kind: 'admin' };

/** `CommandBus.run`'s contract, in memory. */
function fakeBus(em: FakeLayoutEm, actor: CommandActor = ADMIN) {
  const entries: RecordedEntry[] = [];
  return {
    entries,
    async run<T>(command: Command<T>): Promise<T> {
      const rollback = em.snapshot();
      try {
        const before = command.capture ? await command.capture({ em: em.asEm(), actor }) : null;
        const outcome: CommandOutcome<T> = await command.run({ em: em.asEm(), actor });
        if (outcome.skipAudit !== true) {
          entries.push({
            action: command.action,
            objectId: command.objectId,
            actor,
            stateBefore: outcome.before !== undefined ? outcome.before : before,
            stateAfter: outcome.after ?? null,
          });
        }
        return outcome.result;
      } catch (error) {
        rollback();
        throw error;
      }
    },
  };
}

const BOTH = { en: 'Company name', pl: 'Nazwa firmy' };
const OTHER = { en: 'Other', pl: 'Inne' };

function harness(actor: CommandActor = ADMIN) {
  const em = new FakeLayoutEm();
  const bus = fakeBus(em, actor);
  const registry = widgetRegistry();
  return { em, bus, registry };
}

async function refusal(promise: Promise<unknown>): Promise<HttpError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HttpError);
  return error as HttpError;
}

/** A row's audit state as D-300.42 writes it. */
const audited = (
  fieldKey: string,
  version: number,
  value: Partial<Record<'labels' | 'helps' | 'placeholders', Record<string, string>>> & { section?: string; before?: string; after?: string; hidden?: boolean; readOnly?: boolean } = {},
) => ({
  fieldKey,
  labels: value.labels ?? null,
  helps: value.helps ?? null,
  placeholders: value.placeholders ?? null,
  section: value.section ?? null,
  before: value.before ?? null,
  after: value.after ?? null,
  hidden: value.hidden ?? false,
  readOnly: value.readOnly ?? false,
  version,
});

describe('custom_fields.form_layout.set (T056, D-300.44)', () => {
  it('writes each field’s row at a fresh version, writes one operation, and answers its id — never revert records', async () => {
    const { em, bus, registry } = harness();
    const result = await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: 0, labels: BOTH },
        { key: 'kind', version: 0, position: { after: 'name' }, hidden: true },
      ]),
    );
    expect(result.rows.map((row) => row.fieldKey)).toEqual(['kind', 'note']);
    expect(result.rows.every((row) => row.version > 0)).toBe(true);
    expect(result).not.toHaveProperty('revert');
    expect(em.rows.find((row) => row.fieldKey === 'note')).toMatchObject({ labels: BOTH, hidden: false, readOnly: false });
    expect(em.rows.find((row) => row.fieldKey === 'kind')).toMatchObject({ after: 'name', before: null, section: null, hidden: true });
    expect(em.operations).toHaveLength(1);
    expect(em.operations[0]).toMatchObject({ id: result.operationId, formId: 'widget.edit', action: 'set', undoStatus: 'none', requestedByAdminUserId: 'admin-1' });
    const note = em.rowOf('widget.edit', 'note')!;
    const kind = em.rowOf('widget.edit', 'kind')!;
    expect(em.operations[0]!.revertState).toEqual([
      { recordId: note.id, before: null, after: { fieldKey: 'note', version: note.version, content: expect.objectContaining({ labels: BOTH }) } },
      { recordId: kind.id, before: null, after: { fieldKey: 'kind', version: kind.version, content: expect.objectContaining({ hidden: true, after: 'name' }) } },
    ]);
    expect(bus.entries).toHaveLength(1);
    expect(bus.entries[0]).toMatchObject({ action: FORM_LAYOUT_ACTIONS.set, objectId: 'widget.edit' });
  });

  it('stores a text in any translation language beside English, a language left empty not at all (issue #2599)', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: { en: 'Note', pl: ' ', de: 'Notiz' } }]));
    expect(em.rowOf('widget.edit', 'note')).toMatchObject({ labels: { en: 'Note', de: 'Notiz' } });
  });

  it('records each changed row’s values before and after, with the operationId (D-300.42)', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const v1 = em.versionOf('widget.edit', 'note');
    const second = await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: v1, labels: OTHER },
        { key: 'kind', version: 0, position: { before: 'name' }, readOnly: true },
      ]),
    );
    const entry = bus.entries[1]!;
    expect(entry.stateBefore).toEqual({ formId: 'widget.edit', operationId: second.operationId, rows: [audited('note', v1, { labels: BOTH })] });
    expect(entry.stateAfter).toEqual({
      formId: 'widget.edit',
      operationId: second.operationId,
      changedKeys: ['note', 'kind'],
      rows: [
        audited('note', em.versionOf('widget.edit', 'note'), { labels: OTHER }),
        audited('kind', em.versionOf('widget.edit', 'kind'), { before: 'name', readOnly: true }),
      ],
    });
    for (const state of [entry.stateBefore, entry.stateAfter]) {
      for (const row of ((state?.['rows'] ?? []) as Record<string, unknown>[])) {
        expect(Object.keys(row).sort()).toEqual([...FORM_LAYOUT_AUDIT_KEYS].sort());
      }
    }
  });

  it('refuses a batch the form does not admit with 422 FORM_LAYOUT_OVERRIDE_INVALID, writing nothing', async () => {
    const { em, bus, registry } = harness();
    const error = await refusal(
      bus.run(
        setFormLayoutCommand(registry, 'widget.create', [
          { key: 'note', version: 0, labels: BOTH },
          { key: 'note2', version: 0, labels: BOTH },
          { key: 'note', version: 0, helps: BOTH } as never,
          { key: 'name', version: 0, hidden: true },
          { key: 'name', version: 0, readOnly: true } as never,
          { key: 'kind', version: 0, position: { section: 'nowhere' } },
          { key: 'code', version: 0, labels: { pl: 'Tylko po polsku' } },
          { key: 'code', version: 0, placeholders: { en: 'x'.repeat(201), pl: 'ok' } } as never,
        ]),
      ),
    );
    expect(error).toMatchObject({ statusCode: 422, code: ERROR_CODES.FORM_LAYOUT_OVERRIDE_INVALID });
    expect(error.details).toEqual([
      { path: 'fields.1.key', code: 'unknown-field' },
      { path: 'fields.2.help', code: 'override-not-accepted' },
      { path: 'fields.3.hidden', code: 'hidden-required-field' },
      { path: 'fields.4.readOnly', code: 'required-not-fillable' },
      { path: 'fields.5.position', code: 'unknown-section' },
      { path: 'fields.6.label', code: 'language-missing' },
      { path: 'fields.7.placeholder', code: 'too-long' },
    ]);
    expect(em.rows).toEqual([]);
    expect(em.operations).toEqual([]);
    expect(bus.entries).toEqual([]);
  });

  it('refuses an undeclared form with unknown-form (D-300.46)', async () => {
    const { bus, registry } = harness();
    const error = await refusal(bus.run(setFormLayoutCommand(registry, 'widget.nope', [{ key: 'note', version: 0, labels: BOTH }])));
    expect(error.details).toEqual([{ path: 'formId', code: 'unknown-form' }]);
  });

  it('refuses hidden or readOnly on an effectively required create-form field with no exemption (T089, D-300.12)', async () => {
    const { bus, registry } = harness();
    const error = await refusal(bus.run(setFormLayoutCommand(registry, 'widget.create', [{ key: 'name', version: 0, readOnly: true }])));
    expect(error.details).toEqual([{ path: 'fields.0.readOnly', code: 'required-not-fillable' }]);
    await expect(bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'name', version: 0, readOnly: true }]))).resolves.toBeDefined();
  });

  it('answers a stale version with 409 FORM_LAYOUT_VERSION_CONFLICT naming the keys, writing nothing', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const error = await refusal(
      bus.run(
        setFormLayoutCommand(registry, 'widget.edit', [
          { key: 'kind', version: 0, hidden: true },
          { key: 'note', version: 0, labels: { en: 'Late', pl: 'Późno' } },
        ]),
      ),
    );
    expect(error).toMatchObject({ statusCode: 409, code: ERROR_CODES.FORM_LAYOUT_VERSION_CONFLICT, details: { keys: ['note'] } });
    expect(em.rows.map((row) => [row.fieldKey, row.labels])).toEqual([['note', BOTH]]);
    expect(em.operations).toHaveLength(1);
  });

  it('never reuses a version: a row reset and set again is a new version, so a screen holding the old one gets 409 (no lost update)', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const read = em.versionOf('widget.edit', 'note');
    await bus.run(resetFormLayoutCommand('widget.edit', ['note']));
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: OTHER }]));
    expect(em.versionOf('widget.edit', 'note')).toBeGreaterThan(read);
    // The screen that read the first row saves over the newer one.
    const error = await refusal(bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: read, labels: { en: 'Stale', pl: 'Stare' } }])));
    expect(error).toMatchObject({ statusCode: 409, code: ERROR_CODES.FORM_LAYOUT_VERSION_CONFLICT });
    expect(em.rows[0]!.labels).toEqual(OTHER);
  });

  it('answers a concurrent first write of the same key — the unique key, matched by name — with the same 409', async () => {
    const { em, bus, registry } = harness();
    em.beforeFlush = () => {
      em.beforeFlush = undefined;
      em.rows.push(Object.assign(Object.create(FormLayoutOverride.prototype) as Row, { formId: 'widget.edit', fieldKey: 'note', version: 99 }));
    };
    const error = await refusal(bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }])));
    expect(error).toMatchObject({ statusCode: 409, code: ERROR_CODES.FORM_LAYOUT_VERSION_CONFLICT });
  });

  it('leaves an unchanged row and its version alone and records nothing; an empty entry deletes the row', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const v1 = em.versionOf('widget.edit', 'note');
    const same = await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: v1, labels: { pl: BOTH.pl, en: BOTH.en } }]));
    expect(same.operationId).toBeNull();
    expect(em.versionOf('widget.edit', 'note')).toBe(v1);
    expect(bus.entries).toHaveLength(1);
    expect(em.operations).toHaveLength(1);
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: v1 }]));
    expect(em.rows).toEqual([]);
    expect(bus.entries).toHaveLength(2);
  });
});

describe('custom_fields.form_layout.undo(operationId) (T117, D-300.43)', () => {
  const refusedUndo = (bus: ReturnType<typeof fakeBus>, registry: SealedFormRegistry, operationId: string) => refusal(bus.run(undoFormLayoutCommand(registry, operationId)));

  it('restores every row of the operation by its id, marks it reverted, and records values', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const note = em.rowOf('widget.edit', 'note')!;
    const second = await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: note.version, labels: OTHER },
        { key: 'kind', version: 0, hidden: true },
      ]),
    );
    const kind = em.rowOf('widget.edit', 'kind')!;
    const undone = await bus.run(undoFormLayoutCommand(registry, second.operationId!));
    expect(undone).toMatchObject({ operationId: second.operationId, formId: 'widget.edit', undoStatus: 'reverted', reverted: [note.id, kind.id], conflicts: [] });
    expect(em.rows.map((row) => [row.id, row.fieldKey, row.labels])).toEqual([[note.id, 'note', BOTH]]);
    expect(em.operations[1]).toMatchObject({ undoStatus: 'reverted', undoneAt: expect.any(Date), undoOperationId: expect.any(String) });
    const entry = bus.entries.at(-1)!;
    expect(entry).toMatchObject({ action: FORM_LAYOUT_ACTIONS.undo, objectId: second.operationId });
    expect(entry.stateBefore).toMatchObject({ operationId: second.operationId, rows: [audited('note', expect.any(Number) as never, { labels: OTHER }), audited('kind', expect.any(Number) as never, { hidden: true })] });
    expect(entry.stateAfter).toMatchObject({ operationId: second.operationId, conflicts: [], rows: [audited('note', em.versionOf('widget.edit', 'note'), { labels: BOTH })] });
  });

  it('refuses a row changed since (changed_since_operation), all-or-nothing per row, and reverts the rest', async () => {
    const { em, bus, registry } = harness();
    const first = await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: 0, labels: BOTH },
        { key: 'kind', version: 0, hidden: true },
      ]),
    );
    const kind = em.rowOf('widget.edit', 'kind')!;
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'kind', version: kind.version, readOnly: true }]));
    const undone = await bus.run(undoFormLayoutCommand(registry, first.operationId!));
    expect(undone).toMatchObject({ undoStatus: 'partially_reverted', conflicts: [{ recordId: kind.id, fieldKey: 'kind', reason: 'changed_since_operation' }] });
    expect(em.rows.map((row) => [row.fieldKey, row.readOnly])).toEqual([['kind', true]]);
    expect(em.operations[0]!.undoStatus).toBe('partially_reverted');
  });

  it('failure A: never deletes a newer row recreated after a reset on the same key — a conflict', async () => {
    const { em, bus, registry } = harness();
    const created = await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const first = em.rowOf('widget.edit', 'note')!;
    await bus.run(resetFormLayoutCommand('widget.edit', ['note']));
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: OTHER }]));
    const undone = await bus.run(undoFormLayoutCommand(registry, created.operationId!));
    expect(undone).toMatchObject({ undoStatus: 'none', reverted: [], conflicts: [{ recordId: first.id, fieldKey: 'note', reason: 'changed_since_operation' }] });
    expect(em.rows.map((row) => row.labels)).toEqual([OTHER]);
    // Nothing was reverted: the operation keeps no undo time and no undo action.
    expect(em.operations[0]).toMatchObject({ undoStatus: 'none', undoneAt: null, undoOperationId: null });
  });

  it('keeps the first undo’s time and action id through a retry that restores nothing more', async () => {
    const { em, bus, registry } = harness();
    const first = await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: 0, labels: BOTH },
        { key: 'kind', version: 0, hidden: true },
      ]),
    );
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'kind', version: em.versionOf('widget.edit', 'kind'), readOnly: true }]));
    await bus.run(undoFormLayoutCommand(registry, first.operationId!));
    const { undoneAt, undoOperationId } = em.operations[0]!;
    expect(undoOperationId).toEqual(expect.any(String));
    const retry = await bus.run(undoFormLayoutCommand(registry, first.operationId!));
    expect(retry.undoStatus).toBe('partially_reverted');
    expect(em.operations[0]).toMatchObject({ undoneAt, undoOperationId });
  });

  it('failure C: a row moved by rekey since the operation is a conflict, not a false "reverted"', async () => {
    const { em, bus } = harness();
    // Before the rename `sku` was a live key: the operator set it then.
    const before = sealedFormRegistry({
      fieldSets: [{ moduleId: 'widgets', set: defineFieldSet({ id: 'widget', ownerModuleId: 'widgets', fields: [{ key: 'sku', type: 'string', required: false, accepts: ['label'] }] }) }],
      adminForms: [{ moduleId: 'widgets', form: defineAdminForm({ id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['sku'] }] }) }],
      origins: ORIGINS,
    });
    const created = await bus.run(setFormLayoutCommand(before, 'widget.edit', [{ key: 'sku', version: 0, labels: BOTH }]));
    const row = em.rowOf('widget.edit', 'sku')!;
    // The release renames it to `code`, and the boot rekey moves the row.
    const after = widgetRegistry();
    await bus.run(rekeyFormLayoutCommand('widget.edit', after.layoutRekeys(await em.find(FormLayoutOverride, {}))));
    expect(em.rows.map((r) => [r.id, r.fieldKey])).toEqual([[row.id, 'code']]);
    const undone = await bus.run(undoFormLayoutCommand(after, created.operationId!));
    expect(undone).toMatchObject({ undoStatus: 'none', reverted: [], conflicts: [{ recordId: row.id, fieldKey: 'sku', reason: 'changed_since_operation' }] });
    expect(em.rows).toHaveLength(1);
  });

  it('re-inserts a row a reset deleted with its own id, only while its (form, key) slot is free', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }, { key: 'kind', version: 0, hidden: true }]));
    const note = em.rowOf('widget.edit', 'note')!;
    const kind = em.rowOf('widget.edit', 'kind')!;
    const reset = await bus.run(resetFormLayoutCommand('widget.edit'));
    // A newer row takes `kind`'s slot.
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'kind', version: 0, readOnly: true }]));
    const undone = await bus.run(undoFormLayoutCommand(registry, reset.operationId!));
    expect(undone).toMatchObject({ undoStatus: 'partially_reverted', reverted: [note.id], conflicts: [{ recordId: kind.id, fieldKey: 'kind', reason: 'changed_since_operation' }] });
    expect(em.rowOf('widget.edit', 'note')).toMatchObject({ id: note.id, labels: BOTH });
    expect(em.rowOf('widget.edit', 'kind')).toMatchObject({ readOnly: true, hidden: false });
    expect(em.rowOf('widget.edit', 'kind')!.id).not.toBe(kind.id);
  });

  it('re-validates what it would restore against today’s declarations (no-longer-valid), and retries a partial undo', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const note = em.rowOf('widget.edit', 'note')!;
    const changed = await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: note.version },
        { key: 'kind', version: 0, hidden: true },
      ]),
    );
    const kind = em.rowOf('widget.edit', 'kind')!;
    // The owner no longer invites a label on `note`: restoring it would be a row `set` refuses.
    const narrowed = widgetRegistry(undefined, ['help']);
    const partial = await bus.run(undoFormLayoutCommand(narrowed, changed.operationId!));
    expect(partial).toMatchObject({ undoStatus: 'partially_reverted', reverted: [kind.id], conflicts: [{ recordId: note.id, fieldKey: 'note', reason: 'no-longer-valid' }] });
    expect(em.rows).toEqual([]);
    // The owner invites it again: the retry restores the conflicted row, and only that one.
    const retried = await bus.run(undoFormLayoutCommand(registry, changed.operationId!));
    expect(retried).toMatchObject({ undoStatus: 'reverted', conflicts: [] });
    expect(em.rows.map((row) => [row.id, row.fieldKey, row.labels])).toEqual([[note.id, 'note', BOTH]]);
    expect(em.operations[1]!.undoStatus).toBe('reverted');
  });

  it('answers a reverted operation with 409 FORM_LAYOUT_OPERATION_ALREADY_REVERTED and records nothing', async () => {
    const { em, bus, registry } = harness();
    const first = await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    await bus.run(undoFormLayoutCommand(registry, first.operationId!));
    const entries = bus.entries.length;
    const sequence = em.sequence;
    const error = await refusedUndo(bus, registry, first.operationId!);
    expect(error).toMatchObject({ statusCode: 409, code: ERROR_CODES.FORM_LAYOUT_OPERATION_ALREADY_REVERTED });
    expect(bus.entries).toHaveLength(entries);
    expect(em.sequence).toBe(sequence);
  });

  it('is allowed while the form is undeclared: its rows are ignored anyway', async () => {
    const { em, bus, registry } = harness();
    const first = await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const gone = sealedFormRegistry({ fieldSets: [], adminForms: [], origins: ORIGINS });
    const undone = await bus.run(undoFormLayoutCommand(gone, first.operationId!));
    expect(undone.undoStatus).toBe('reverted');
    expect(em.rows).toEqual([]);
  });

  it('compares stored content whatever key order the store gives it back in (jsonb reorders keys)', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const changed = await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: em.versionOf('widget.edit', 'note'), labels: OTHER }]));
    const reorder = (value: unknown): unknown =>
      value === null || typeof value !== 'object' || Array.isArray(value)
        ? value
        : Object.fromEntries(Object.entries(value as Record<string, unknown>).reverse().map(([key, inner]) => [key, reorder(inner)]));
    const operation = em.operations[1]!;
    operation.revertState = (operation.revertState as unknown[]).map(reorder);
    const undone = await bus.run(undoFormLayoutCommand(registry, changed.operationId!));
    expect(undone).toMatchObject({ undoStatus: 'reverted', conflicts: [] });
  });

  it('answers 404 for an operation that does not exist', async () => {
    const { bus, registry } = harness();
    const error = await refusedUndo(bus, registry, 'op-404');
    expect(error).toMatchObject({ statusCode: 404, code: ERROR_CODES.NOT_FOUND });
  });
});

describe('custom_fields.form_layout.reset (T057, D-300.42)', () => {
  it('deletes the named rows, or all of the form’s, recording their values before and null after; its operation undoes it', async () => {
    const { em, bus, registry } = harness();
    await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: 0, labels: BOTH },
        { key: 'kind', version: 0, hidden: true },
      ]),
    );
    await bus.run(setFormLayoutCommand(registry, 'widget.create', [{ key: 'note', version: 0, labels: BOTH }]));
    const kindVersion = em.versionOf('widget.edit', 'kind');
    const one = await bus.run(resetFormLayoutCommand('widget.edit', ['kind']));
    expect((await em.find(FormLayoutOverride, {})).map((row) => [row.formId, row.fieldKey])).toEqual([
      ['widget.create', 'note'],
      ['widget.edit', 'note'],
    ]);
    expect(bus.entries.at(-1)).toEqual({
      action: FORM_LAYOUT_ACTIONS.reset,
      objectId: 'widget.edit',
      actor: ADMIN,
      stateBefore: { formId: 'widget.edit', operationId: one.operationId, rows: [audited('kind', kindVersion, { hidden: true })] },
      stateAfter: null,
    });
    expect(em.operations.at(-1)).toMatchObject({ id: one.operationId, action: 'reset' });
    await bus.run(resetFormLayoutCommand('widget.edit'));
    expect(em.rows.map((row) => row.formId)).toEqual(['widget.create']);
    await bus.run(undoFormLayoutCommand(registry, one.operationId!));
    expect(em.rows.find((row) => row.fieldKey === 'kind')).toMatchObject({ formId: 'widget.edit', hidden: true });
  });

  it('records nothing and writes no operation when nothing was there', async () => {
    const { em, bus } = harness();
    const result = await bus.run(resetFormLayoutCommand('widget.edit'));
    expect(result.operationId).toBeNull();
    expect(bus.entries).toEqual([]);
    expect(em.operations).toEqual([]);
  });
});

describe('custom_fields.form_layout.rekey (T057, FR-099, D-300.47)', () => {
  it('rewrites an alias row to its live key once, by the system actor, keys only, and is idempotent', async () => {
    const { em, bus, registry } = harness(SYSTEM);
    em.create(FormLayoutOverride, { formId: 'widget.edit', fieldKey: 'sku', labels: BOTH, version: 4 });
    em.sequence = 4; // the version came from the sequence
    await em.flush();
    const rekeys = registry.layoutRekeys(await em.find(FormLayoutOverride, {}));
    expect(rekeys).toEqual([{ formId: 'widget.edit', from: 'sku', to: 'code' }]);
    const first = await bus.run(rekeyFormLayoutCommand('widget.edit', rekeys));
    expect(first.rekeyed).toEqual(rekeys);
    expect(em.rows.map((row) => [row.fieldKey, row.labels])).toEqual([['code', BOTH]]);
    expect(em.rows[0]!.version).toBeGreaterThan(4);
    expect(bus.entries).toEqual([
      { action: FORM_LAYOUT_ACTIONS.rekey, objectId: 'widget.edit', actor: SYSTEM, stateBefore: null, stateAfter: { formId: 'widget.edit', rekeyed: [{ from: 'sku', to: 'code' }] } },
    ]);
    expect(registry.layoutRekeys(await em.find(FormLayoutOverride, {}))).toEqual([]);
    const again = await bus.run(rekeyFormLayoutCommand('widget.edit', rekeys));
    expect(again.rekeyed).toEqual([]);
    expect(bus.entries).toHaveLength(1);
  });

  it('leaves an alias row shadowed by a live row alone, and the detail lists it as orphaned at once (D-300.47)', async () => {
    const { em, bus, registry } = harness(SYSTEM);
    em.create(FormLayoutOverride, { formId: 'widget.edit', fieldKey: 'sku', labels: BOTH, version: 1 });
    em.create(FormLayoutOverride, { formId: 'widget.edit', fieldKey: 'code', labels: OTHER, version: 2 });
    await em.flush();
    const rows = await em.find(FormLayoutOverride, {});
    expect(registry.layoutRekeys(rows)).toEqual([]);
    const forced = await bus.run(rekeyFormLayoutCommand('widget.edit', [{ formId: 'widget.edit', from: 'sku', to: 'code' }]));
    expect(forced.rekeyed).toEqual([]);
    const detail = registry.layoutForm('widget.edit', rows.map((row) => ({ ...row })))!;
    expect(detail.fields.find((field) => field.key === 'sku')).toMatchObject({ core: null, status: 'orphaned' });
    expect(detail.fields.find((field) => field.key === 'code')).toMatchObject({ status: 'active' });
  });

  it('then lists a row on a removed key as orphaned, and one holding a kind no longer accepted as no-longer-accepted', async () => {
    const { em, registry } = harness();
    em.create(FormLayoutOverride, { formId: 'widget.edit', fieldKey: 'removedKey', labels: BOTH, version: 1 });
    em.create(FormLayoutOverride, { formId: 'widget.edit', fieldKey: 'note', hidden: true, version: 1 });
    await em.flush();
    const rows = (await em.find(FormLayoutOverride, {})).map((row) => ({ ...row }));
    const detail = registry.layoutForm('widget.edit', rows)!;
    expect(detail.fields.find((field) => field.key === 'removedKey')).toMatchObject({ core: null, status: 'orphaned' });
    expect(detail.fields.find((field) => field.key === 'note')).toMatchObject({ status: 'no-longer-accepted' });
  });
});
