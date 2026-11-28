import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES, defineAdminForm, defineFieldSet, PRESENTATION_OVERRIDES, type FieldOverride, type ModuleOrigin } from '@endora-commerce/contracts';
import type { AuditState, Command, CommandActor, CommandOutcome } from '@endora-commerce/platform/commands';
import { sealedFormRegistry, type SealedFormRegistry } from '@endora-commerce/test-kit/forms';
import { FORM_LAYOUT_OVERRIDE_UNIQUE, FormLayoutOverride } from '../entities/form-layout-override.entity.js';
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
 * `specs/193-admin-form-extensions/` WP-L1 T056, T057, T089 (FR-091 – FR-093,
 * FR-099, D-300.12; `contracts/operator-form-layout.md` §2, §5): the operator
 * layout's Commands over an in-memory table and a bus that rolls a throw back
 * and records one entry unless the Command answers `skipAudit`. The database's
 * own half — the row lock and the named unique key — is the contract test's
 * (`backend/test/contract/custom_fields/form-layout.contract.test.ts`).
 */
const WIDGET = defineFieldSet({
  id: 'widget',
  ownerModuleId: 'widgets',
  fields: [
    { key: 'name', type: 'string', required: true, bounds: { maxLength: 100 }, accepts: ['label', 'help', 'placeholder', 'position', 'readOnly'] },
    { key: 'code', type: 'string', required: false, accepts: [...PRESENTATION_OVERRIDES], deprecatedAliases: [{ key: 'sku', since: '0.113.0' }] },
    { key: 'kind', type: 'enum', options: ['a', 'b'], required: false, accepts: [...PRESENTATION_OVERRIDES] },
    { key: 'note', type: 'string', required: false, accepts: ['label'] },
  ],
});
const WIDGET_CREATE = defineAdminForm({ id: 'widget.create', fieldSet: 'widget', mode: 'create', sections: [{ key: 'main', keys: ['name', 'code'] }, { key: 'more', keys: ['kind', 'note'] }] });
const WIDGET_EDIT = defineAdminForm({ id: 'widget.edit', fieldSet: 'widget', mode: 'edit', sections: [{ key: 'main', keys: ['name', 'code', 'kind', 'note'] }] });

const ORIGINS: Record<string, ModuleOrigin> = { widgets: 'core', acme: 'deployment', acme_erp: 'deployment', custom_fields: 'core' };

/** A sealed registry over the widget forms; `acme` hides `kind` on the create form and makes `code` read-only. */
function widgetRegistry(present: Set<string> = new Set(Object.keys(ORIGINS))): SealedFormRegistry {
  const override = (value: Omit<FieldOverride, 'reason'>) => ({ moduleId: 'acme', override: { reason: 'Because.', ...value } as FieldOverride });
  return sealedFormRegistry({
    fieldSets: [{ moduleId: 'widgets', set: WIDGET }],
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

/** The table, in memory: committed rows, plus what the open transaction created and removed. */
class FakeLayoutEm {
  rows: Row[] = [];
  #created: Row[] = [];
  #removed = new Set<Row>();
  /** Called at flush, before the unique key is checked: lets a test land a concurrent write. */
  beforeFlush: (() => void) | undefined;

  async find(_entity: unknown, where: { formId?: string; fieldKey?: string | { $in: string[] } }): Promise<Row[]> {
    const keys = where.fieldKey === undefined ? undefined : typeof where.fieldKey === 'string' ? [where.fieldKey] : where.fieldKey.$in;
    return this.rows
      .filter((row) => (where.formId === undefined || row.formId === where.formId) && (keys === undefined || keys.includes(row.fieldKey)))
      .sort((a, b) => (a.formId + '\0' + a.fieldKey < b.formId + '\0' + b.fieldKey ? -1 : 1));
  }

  create(_entity: unknown, data: Partial<Row>): Row {
    const row = Object.assign(Object.create(FormLayoutOverride.prototype) as Row, {
      id: `row-${String(this.rows.length + this.#created.length + 1)}`,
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
      if (seen.has(key)) {
        throw Object.assign(new Error(`duplicate key value violates unique constraint "${FORM_LAYOUT_OVERRIDE_UNIQUE}"`), {
          code: '23505',
          constraint: FORM_LAYOUT_OVERRIDE_UNIQUE,
        });
      }
      seen.add(key);
    }
    this.rows = next;
    this.#created = [];
    this.#removed.clear();
  }

  /** Open a transaction: what a throw must leave as it was. */
  snapshot(): () => void {
    const saved = this.rows.map((row) => Object.assign(Object.create(FormLayoutOverride.prototype) as Row, row, {
      labels: row.labels && { ...row.labels },
      helps: row.helps && { ...row.helps },
      placeholders: row.placeholders && { ...row.placeholders },
    }));
    return () => {
      this.rows = saved;
      this.#created = [];
      this.#removed.clear();
    };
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
const SENTINEL = { en: 'S193-LABEL-EN', pl: 'S193-LABEL-PL' };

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

describe('custom_fields.form_layout.set (T056)', () => {
  it('writes each field’s row at version 1 and answers the form’s rows and what undoes them', async () => {
    const { em, bus, registry } = harness();
    const result = await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: 0, labels: BOTH },
        { key: 'kind', version: 0, position: { after: 'name' }, hidden: true },
      ]),
    );
    expect(result.rows.map((row) => [row.fieldKey, row.version])).toEqual([
      ['kind', 1],
      ['note', 1],
    ]);
    expect(em.rows.find((row) => row.fieldKey === 'note')).toMatchObject({ labels: BOTH, hidden: false, readOnly: false });
    expect(em.rows.find((row) => row.fieldKey === 'kind')).toMatchObject({ after: 'name', before: null, section: null, hidden: true });
    expect(result.revert).toEqual([
      { recordId: 'note', before: { content: null }, after: { version: 1 } },
      { recordId: 'kind', before: { content: null }, after: { version: 1 } },
    ]);
    expect(bus.entries).toHaveLength(1);
    expect(bus.entries[0]).toMatchObject({ action: FORM_LAYOUT_ACTIONS.set, objectId: 'widget.edit' });
  });

  it('records names only: keys, versions, kinds and position keys — never the operator’s text', async () => {
    const { bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: SENTINEL }]));
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 1, labels: { en: 'Other', pl: 'Inne' } }]));
    const [, second] = bus.entries;
    expect(JSON.stringify(bus.entries)).not.toMatch(/S193-LABEL|Other|Inne/u);
    expect(second!.stateBefore).toEqual({ formId: 'widget.edit', rows: [{ fieldKey: 'note', version: 1, kinds: ['label'], section: null, before: null, after: null }] });
    expect(second!.stateAfter).toEqual({
      formId: 'widget.edit',
      changedKeys: ['note'],
      rows: [{ fieldKey: 'note', version: 2, kinds: ['label'], section: null, before: null, after: null }],
    });
    for (const entry of bus.entries) {
      for (const state of [entry.stateBefore, entry.stateAfter]) {
        for (const row of ((state?.['rows'] ?? []) as Record<string, unknown>[])) {
          expect(Object.keys(row).every((key) => (FORM_LAYOUT_AUDIT_KEYS as readonly string[]).includes(key))).toBe(true);
        }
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
          { key: 'code', version: 0, labels: { en: 'Only English' } },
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
    expect(bus.entries).toEqual([]);
  });

  it('refuses an undeclared form with unknown-form', async () => {
    const { bus, registry } = harness();
    const error = await refusal(bus.run(setFormLayoutCommand(registry, 'widget.nope', [{ key: 'note', version: 0, labels: BOTH }])));
    expect(error.details).toEqual([{ path: 'formId', code: 'unknown-form' }]);
  });

  it('refuses hidden or readOnly on an effectively required create-form field with no exemption (T089, D-300.12)', async () => {
    const { bus, registry } = harness();
    const error = await refusal(bus.run(setFormLayoutCommand(registry, 'widget.create', [{ key: 'name', version: 0, readOnly: true }])));
    expect(error.details).toEqual([{ path: 'fields.0.readOnly', code: 'required-not-fillable' }]);
    // The same field read-only on the edit form is presentation, and admitted.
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
    expect(em.rows.map((row) => [row.fieldKey, row.version, row.labels])).toEqual([['note', 1, BOTH]]);
  });

  it('answers a concurrent first write of the same key — the unique key, matched by name — with the same 409', async () => {
    const { em, bus, registry } = harness();
    em.beforeFlush = () => {
      em.beforeFlush = undefined;
      em.rows.push(em.create(FormLayoutOverride, { formId: 'widget.edit', fieldKey: 'note', version: 1 }));
    };
    const error = await refusal(bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }])));
    expect(error).toMatchObject({ statusCode: 409, code: ERROR_CODES.FORM_LAYOUT_VERSION_CONFLICT });
  });

  it('leaves an unchanged row and its version alone, and deletes a row a field leaves empty', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const same = await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 1, labels: { pl: BOTH.pl, en: BOTH.en } }]));
    expect(same.revert).toEqual([]);
    expect(em.rows[0]!.version).toBe(1);
    expect(bus.entries).toHaveLength(1);
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 1 }]));
    expect(em.rows).toEqual([]);
    expect(bus.entries).toHaveLength(2);
  });
});

describe('undo of set and reset (T056, FR-093)', () => {
  it('restores each row to its content before, per row', async () => {
    const { em, bus, registry } = harness();
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    const second = await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: 1, labels: { en: 'Changed', pl: 'Zmienione' } },
        { key: 'kind', version: 0, hidden: true },
      ]),
    );
    const undone = await bus.run(undoFormLayoutCommand('widget.edit', second.revert));
    expect(undone).toMatchObject({ reverted: ['note', 'kind'], conflicts: [], undoStatus: 'reverted' });
    expect(em.rows.map((row) => [row.fieldKey, row.labels])).toEqual([['note', BOTH]]);
    expect(bus.entries.at(-1)).toMatchObject({ action: FORM_LAYOUT_ACTIONS.undo, objectId: 'widget.edit' });
  });

  it('refuses a row changed since, with a conflict report, and reverts the rest', async () => {
    const { em, bus, registry } = harness();
    const first = await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: 0, labels: BOTH },
        { key: 'kind', version: 0, hidden: true },
      ]),
    );
    await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'kind', version: 1, readOnly: true }]));
    const undone = await bus.run(undoFormLayoutCommand('widget.edit', first.revert));
    expect(undone).toMatchObject({ reverted: ['note'], conflicts: [{ recordId: 'kind', reason: 'changed_since_operation' }], undoStatus: 'partially_reverted' });
    expect(em.rows.map((row) => [row.fieldKey, row.readOnly, row.version])).toEqual([['kind', true, 2]]);
  });

  it('is idempotent: a second undo reverts nothing again and records nothing', async () => {
    const { bus, registry } = harness();
    const first = await bus.run(setFormLayoutCommand(registry, 'widget.edit', [{ key: 'note', version: 0, labels: BOTH }]));
    await bus.run(undoFormLayoutCommand('widget.edit', first.revert));
    const entries = bus.entries.length;
    const again = await bus.run(undoFormLayoutCommand('widget.edit', first.revert));
    expect(again).toMatchObject({ reverted: ['note'], conflicts: [], undoStatus: 'reverted' });
    expect(bus.entries).toHaveLength(entries);
  });
});

describe('custom_fields.form_layout.reset (T057)', () => {
  it('deletes the named rows, or all of the form’s, recording the rows before and null after; undo restores them', async () => {
    const { em, bus, registry } = harness();
    await bus.run(
      setFormLayoutCommand(registry, 'widget.edit', [
        { key: 'note', version: 0, labels: BOTH },
        { key: 'kind', version: 0, hidden: true },
      ]),
    );
    await bus.run(setFormLayoutCommand(registry, 'widget.create', [{ key: 'note', version: 0, labels: BOTH }]));
    const one = await bus.run(resetFormLayoutCommand('widget.edit', ['kind']));
    expect((await em.find(FormLayoutOverride, {})).map((row) => [row.formId, row.fieldKey])).toEqual([
      ['widget.create', 'note'],
      ['widget.edit', 'note'],
    ]);
    expect(bus.entries.at(-1)).toMatchObject({
      action: FORM_LAYOUT_ACTIONS.reset,
      stateBefore: { formId: 'widget.edit', rows: [{ fieldKey: 'kind', version: 1, kinds: ['hidden'] }] },
      stateAfter: null,
    });
    await bus.run(resetFormLayoutCommand('widget.edit'));
    expect(em.rows.map((row) => row.formId)).toEqual(['widget.create']);
    await bus.run(undoFormLayoutCommand('widget.edit', one.revert));
    expect(em.rows.find((row) => row.fieldKey === 'kind')).toMatchObject({ formId: 'widget.edit', hidden: true });
  });

  it('records nothing when nothing was there', async () => {
    const { bus } = harness();
    const result = await bus.run(resetFormLayoutCommand('widget.edit'));
    expect(result.revert).toEqual([]);
    expect(bus.entries).toEqual([]);
  });
});

describe('custom_fields.form_layout.rekey (T057, FR-099)', () => {
  it('rewrites an alias row to its live key once, by the system actor, and is idempotent', async () => {
    const { em, bus, registry } = harness(SYSTEM);
    em.create(FormLayoutOverride, { formId: 'widget.edit', fieldKey: 'sku', labels: BOTH, version: 4 });
    await em.flush();
    const rekeys = registry.layoutRekeys(await em.find(FormLayoutOverride, {}));
    expect(rekeys).toEqual([{ formId: 'widget.edit', from: 'sku', to: 'code' }]);
    const first = await bus.run(rekeyFormLayoutCommand('widget.edit', rekeys));
    expect(first.rekeyed).toEqual(rekeys);
    expect(em.rows.map((row) => [row.fieldKey, row.version, row.labels])).toEqual([['code', 5, BOTH]]);
    expect(bus.entries).toEqual([
      { action: FORM_LAYOUT_ACTIONS.rekey, objectId: 'widget.edit', actor: SYSTEM, stateBefore: null, stateAfter: { formId: 'widget.edit', rekeyed: [{ from: 'sku', to: 'code' }] } },
    ]);
    // A second boot finds nothing to rewrite, and a replay of the same rekeys changes nothing.
    expect(registry.layoutRekeys(await em.find(FormLayoutOverride, {}))).toEqual([]);
    const again = await bus.run(rekeyFormLayoutCommand('widget.edit', rekeys));
    expect(again.rekeyed).toEqual([]);
    expect(bus.entries).toHaveLength(1);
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
