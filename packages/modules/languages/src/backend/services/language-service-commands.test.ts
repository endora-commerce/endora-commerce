/**
 * Issue #2474 — a language write is a Command (Constitution XIII).
 *
 * The four writes the dictionary admin screen makes through
 * `languageAdminPort` (`create`, `update`, `setDefault`, `remove`) and the
 * legacy `PUT /api/v1/admin/languages/:code` (`upsert`) run through the
 * **real** `CommandBus` here, with a recording audit port and an in-memory
 * EntityManager. The bus writes the one entry, naming the operator, in the
 * write's own transaction; the service writes none by hand.
 *
 * A `Language` is `@GlobalEntity` and is about no tenant-scoped record, so its
 * entry may carry values (`specs/conventions/audit-state.md` §5). The action
 * names, the object and the recorded state are the ones written by hand before.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Language } from '../entities/language.entity.js';
import { LanguageService } from './language-service.js';

const ADMIN_USER = randomUUID();

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value !== null && typeof value === 'object' && '$ne' in value) {
      return row[key] !== (value as { $ne: unknown }).$ne;
    }
    return row[key] === value;
  });
}

/**
 * Two views of one table: the Command's transactional `em` (what the bus
 * forks) and the service's own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows. Only
 * `Language` rows are held; any other entity reads as an empty table.
 */
function memoryEms(stored: Row[]) {
  const rows: Row[] = [...stored];
  const writesOutside: string[] = [];
  const table = (entity: unknown): Row[] => (entity === Language ? rows : []);
  const reads = {
    findOne: async (entity: unknown, where: Row): Promise<Row | null> =>
      table(entity).find((row) => matches(row, where)) ?? null,
    find: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)),
    count: async (entity: unknown, where: Row) =>
      table(entity).filter((row) => matches(row, where)).length,
  };
  const tx = {
    ...reads,
    create: (entity: new () => object, data: Row) => Object.assign(new entity(), data) as Row,
    persist(row: Row) {
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(row: Row) {
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
      return this;
    },
    nativeUpdate: async (entity: unknown, where: Row, data: Row) => {
      const hit = table(entity).filter((row) => matches(row, where));
      for (const row of hit) Object.assign(row, data);
      return hit.length;
    },
    flush: async () => undefined,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    ...reads,
    create: (entity: new () => object, data: Row) => {
      writesOutside.push('create');
      return Object.assign(new entity(), data) as Row;
    },
    persist(row: Row) {
      writesOutside.push('persist');
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(row: Row) {
      writesOutside.push('remove');
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
      return this;
    },
    nativeUpdate: async (entity: unknown, where: Row, data: Row) => {
      writesOutside.push('nativeUpdate');
      const hit = table(entity).filter((row) => matches(row, where));
      for (const row of hit) Object.assign(row, data);
      return hit.length;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return { rows, tx, outside, writesOutside };
}

function storedLanguage(code: string, extra: Row = {}): Row {
  return Object.assign(new Language(), {
    code,
    label: `${code} label`,
    nativeLabel: `${code} native`,
    isRtl: false,
    fallbackCode: null,
    isDefault: false,
    isActive: true,
    sortOrder: 0,
    ...extra,
  }) as unknown as Row;
}

function harness(stored: Row[] = []) {
  const ems = memoryEms(stored);
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  const auditPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async (input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return {} as never;
    },
  };
  // A writer that still records by hand reaches this port, not the bus's, so
  // its rows are counted in `handWritten` rather than as the Command's entry.
  const handPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      handWritten.push(structuredClone(input));
      return input as never;
    },
    record: auditPort.record,
  };
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, auditPort as never, events as never);
  const invalidate = vi.fn(async () => undefined);
  // Each argument answers both the shape it has now and the shape it had in
  // that position before the Commands, so a service still built the old way
  // fails on what it records rather than on a missing method.
  const commandBus = Object.assign(async () => undefined, { run: bus.run.bind(bus) });
  const invalidateArg = Object.assign(invalidate, handPort);
  const service = new LanguageService(
    () => ems.outside as unknown as EntityManager,
    commandBus as never,
    invalidateArg as never,
  );
  return { service, entries, handWritten, invalidate, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'languages command test', fn);
}

describe('a language write is a Command (#2474)', () => {
  it('create records one `language.create` entry naming the operator, on the transaction', async () => {
    const h = harness([storedLanguage('en-US', { isDefault: true })]);

    await asAdmin(() => h.service.create({ code: 'de-DE', label: 'German', nativeLabel: 'Deutsch' }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language.create',
      objectType: 'language',
      objectId: 'de-DE',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'German' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.rows.map((r) => r['code'])).toEqual(['en-US', 'de-DE']);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('a refused create (a fallback cycle) writes nothing and records nothing', async () => {
    const h = harness([storedLanguage('en-US', { isDefault: true })]);

    await expect(
      asAdmin(() => h.service.create({ code: 'de-DE', label: 'German', nativeLabel: 'Deutsch', fallbackCode: 'de-DE' })),
    ).rejects.toMatchObject({ statusCode: 409 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.rows).toHaveLength(1);
  });

  it('upsert of a new code records one `language.upsert` entry, on the transaction', async () => {
    const h = harness([storedLanguage('en-US', { isDefault: true })]);

    await asAdmin(() => h.service.upsert({ code: 'fr-FR', label: 'French', sortOrder: 3 }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language.upsert',
      objectType: 'language',
      objectId: 'fr-FR',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'French' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.rows.find((r) => r['code'] === 'fr-FR')).toMatchObject({ label: 'French', sortOrder: 3 });
  });

  it('upsert of a stored code changes it and records one `language.upsert` entry', async () => {
    const h = harness([storedLanguage('en-US', { isDefault: true }), storedLanguage('fr-FR')]);

    await asAdmin(() => h.service.upsert({ code: 'fr-FR', label: 'Français', isActive: false }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language.upsert',
      objectId: 'fr-FR',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'Français' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.rows.find((r) => r['code'] === 'fr-FR')).toMatchObject({ label: 'Français', isActive: false });
  });

  it('update records one `language.update` entry with the label and the active flag', async () => {
    const h = harness([storedLanguage('en-US', { isDefault: true }), storedLanguage('pl-PL')]);

    await asAdmin(() => h.service.update('pl-PL', { label: 'Polish', isActive: false, isRtl: true }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language.update',
      objectType: 'language',
      objectId: 'pl-PL',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'Polish', isActive: false },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.rows.find((r) => r['code'] === 'pl-PL')).toMatchObject({ isActive: false, isRtl: true });
  });

  it('setDefault records one `language.set_default` entry about the new default, and demotes the old one on the transaction', async () => {
    const previous = storedLanguage('en-US', { isDefault: true });
    const h = harness([previous, storedLanguage('pl-PL')]);

    const row = await asAdmin(() => h.service.setDefault('pl-PL'));

    expect(row.code).toBe('pl-PL');
    expect(row.isDefault).toBe(true);
    expect(previous['isDefault']).toBe(false);
    expect(h.rows.filter((r) => r['isDefault']).map((r) => r['code'])).toEqual(['pl-PL']);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language.set_default',
      objectType: 'language',
      objectId: 'pl-PL',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { isDefault: true },
    });
    expect(h.writesOutside).toEqual([]);
  });

  it('setDefault on the language that already is the default writes and records nothing', async () => {
    const h = harness([storedLanguage('en-US', { isDefault: true }), storedLanguage('pl-PL')]);

    const row = await asAdmin(() => h.service.setDefault('en-US'));

    expect(row.code).toBe('en-US');
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).not.toHaveBeenCalled();
  });

  it('setDefault on an inactive language is refused and leaves the default where it was', async () => {
    const h = harness([storedLanguage('en-US', { isDefault: true }), storedLanguage('pl-PL', { isActive: false })]);

    await expect(asAdmin(() => h.service.setDefault('pl-PL'))).rejects.toMatchObject({ statusCode: 409 });

    expect(h.rows.filter((r) => r['isDefault']).map((r) => r['code'])).toEqual(['en-US']);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('remove records one `language.delete` entry with the label, on the transaction', async () => {
    const h = harness([storedLanguage('en-US', { isDefault: true }), storedLanguage('pl-PL', { label: 'Polish' })]);

    await asAdmin(() => h.service.remove('pl-PL'));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'language.delete',
      objectType: 'language',
      objectId: 'pl-PL',
      actorAdminUserId: ADMIN_USER,
      stateBefore: { label: 'Polish' },
      stateAfter: null,
    });
    expect(h.rows.map((r) => r['code'])).toEqual(['en-US']);
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('removing a language that does not exist writes nothing and records nothing', async () => {
    const h = harness([storedLanguage('en-US', { isDefault: true })]);

    await asAdmin(() => h.service.remove('xx-XX'));

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.rows).toHaveLength(1);
    expect(h.invalidate).not.toHaveBeenCalled();
  });
});
