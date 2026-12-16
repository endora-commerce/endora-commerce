/**
 * Issue #2474 — a currency write is a Command (Constitution XIII).
 *
 * Both admin surfaces — `/api/v1/admin/currencies/*` (this module's) and
 * `/api/v1/admin/dictionary/currencies/*` (`dictionaries`', over
 * `currencyAdminPort`) — reach `CurrencyService`, and every write there runs
 * as a Command through the **real** `CommandBus` here, with a recording audit
 * port and an in-memory EntityManager. The bus writes the one entry, naming
 * the operator, in the write's own transaction; the service writes none by
 * hand.
 *
 * A `Currency` is `@GlobalEntity` and is about no tenant-scoped record, so its
 * entry may carry values (`specs/conventions/audit-state.md` §5). The action
 * names, the object (`currency`, keyed by the ISO code) and the recorded state
 * are the ones the service wrote by hand before.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Currency } from '../entities/currency.entity.js';
import { CurrencyService } from './currency-service.js';

const ADMIN_USER = randomUUID();

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    if (value !== null && typeof value === 'object' && '$ne' in value) return row[key] !== (value as { $ne: unknown }).$ne;
    return row[key] === value;
  });
}

/**
 * Two views of one table: the Command's transactional `em` (what the bus
 * forks) and the service's own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: Row[]) {
  const rows: Row[] = [...stored];
  const writesOutside: string[] = [];
  const findOne = async (_entity: unknown, where: Row): Promise<Row | null> =>
    rows.find((row) => matches(row, where)) ?? null;
  const find = async (entity: unknown, where: Row): Promise<Row[]> =>
    entity === Currency ? rows.filter((row) => matches(row, where)) : [];
  const count = async (_entity: unknown, where: Row): Promise<number> =>
    rows.filter((row) => matches(row, where)).length;
  const tx = {
    findOne,
    find,
    count,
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
    nativeUpdate: async (_entity: unknown, where: Row, data: Row) => {
      const hit = rows.filter((row) => matches(row, where));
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
    findOne,
    find,
    count,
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
    nativeUpdate: async (_entity: unknown, where: Row, data: Row) => {
      writesOutside.push('nativeUpdate');
      const hit = rows.filter((row) => matches(row, where));
      for (const row of hit) Object.assign(row, data);
      return hit.length;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
  };
  return { rows, tx, outside, writesOutside };
}

function storedCurrency(code: string, extra: Row = {}): Row {
  return Object.assign(new Currency(), {
    code,
    label: `${code} label`,
    symbol: code.slice(0, 1),
    symbolPosition: 'suffix',
    decimalPlaces: 2,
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
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit: vi.fn() };
  const bus = new CommandBus({ em: ems.tx } as never, auditPort as never, events as never);
  // It answers both shapes, so a write that still records by hand is counted
  // rather than failing on a missing method.
  const commandBus = { run: bus.run.bind(bus), record: auditPort.record, recordWithin: auditPort.recordWithin };
  const invalidate = vi.fn(async () => undefined);
  const service = new CurrencyService(
    () => ems.outside as unknown as EntityManager,
    commandBus as never,
    invalidate as never,
  );
  return { service, entries, handWritten, invalidate, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'currencies command test', fn);
}

describe('a currency write is a Command (#2474)', () => {
  it('a create records one `currency.create` entry naming the operator, on the transaction', async () => {
    const h = harness();

    await asAdmin(() => h.service.create({ code: 'XAA', label: 'Probe', symbol: 'X' }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'currency.create',
      objectType: 'currency',
      objectId: 'XAA',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'Probe' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.rows.map((r) => r['code'])).toEqual(['XAA']);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('a create of a code that exists is refused, writes nothing and records nothing', async () => {
    const h = harness([storedCurrency('XAA')]);

    await expect(asAdmin(() => h.service.create({ code: 'XAA', label: 'Again', symbol: 'X' }))).rejects.toMatchObject({
      statusCode: 409,
      code: 'DICTIONARY_ENTRY_CODE_TAKEN',
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.rows[0]?.['label']).toBe('XAA label');
    expect(h.invalidate).not.toHaveBeenCalled();
  });

  it('an upsert of a new code records one `currency.upsert` entry, on the transaction', async () => {
    const h = harness();

    await asAdmin(() => h.service.upsert({ code: 'XAA', label: 'Probe', symbol: 'X', sortOrder: 3 }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'currency.upsert',
      objectType: 'currency',
      objectId: 'XAA',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'Probe' },
    });
    expect(h.rows[0]).toMatchObject({ code: 'XAA', sortOrder: 3 });
    expect(h.writesOutside).toEqual([]);
  });

  it('an upsert of a stored code records one `currency.upsert` entry against it', async () => {
    const h = harness([storedCurrency('XAA'), storedCurrency('XAB')]);

    await asAdmin(() => h.service.upsert({ code: 'XAA', label: 'Renamed', symbol: 'Y', isActive: false }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'currency.upsert',
      objectId: 'XAA',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'Renamed' },
    });
    expect(h.rows[0]).toMatchObject({ label: 'Renamed', symbol: 'Y', isActive: false });
    expect(h.writesOutside).toEqual([]);
  });

  it('an upsert that would deactivate the only active currency is refused and records nothing', async () => {
    const h = harness([storedCurrency('XAA'), storedCurrency('XAB', { isActive: false })]);

    await expect(
      asAdmin(() => h.service.upsert({ code: 'XAA', label: 'Off', symbol: 'X', isActive: false })),
    ).rejects.toMatchObject({ statusCode: 409, code: 'DICTIONARY_LAST_ACTIVE_ENTRY' });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.rows[0]).toMatchObject({ label: 'XAA label', isActive: true });
  });

  it('an update records one `currency.update` entry with the label and the active flag', async () => {
    const h = harness([storedCurrency('XAA'), storedCurrency('XAB')]);

    await asAdmin(() => h.service.update('XAA', { label: 'Renamed', isActive: false, decimalPlaces: 3 }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'currency.update',
      objectType: 'currency',
      objectId: 'XAA',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { label: 'Renamed', isActive: false },
    });
    expect(h.rows[0]).toMatchObject({ decimalPlaces: 3 });
    expect(h.writesOutside).toEqual([]);
  });

  it('an update refused for the default currency records nothing', async () => {
    const h = harness([storedCurrency('XAA', { isDefault: true }), storedCurrency('XAB')]);

    await expect(asAdmin(() => h.service.update('XAA', { isActive: false }))).rejects.toMatchObject({
      statusCode: 409,
      code: 'DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED',
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a new default is one `currency.set_default` entry about the new default; the previous one is demoted on the same transaction', async () => {
    const previous = storedCurrency('XAA', { isDefault: true });
    const h = harness([previous, storedCurrency('XAB')]);

    await asAdmin(() => h.service.setDefault('XAB'));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'currency.set_default',
      objectType: 'currency',
      objectId: 'XAB',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { isDefault: true },
    });
    expect(previous['isDefault']).toBe(false);
    expect(h.rows.filter((r) => r['isDefault']).map((r) => r['code'])).toEqual(['XAB']);
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('promoting the currency that is already the default writes nothing and records nothing', async () => {
    const h = harness([storedCurrency('XAA', { isDefault: true })]);

    await asAdmin(() => h.service.setDefault('XAA'));

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).not.toHaveBeenCalled();
  });

  it('promoting an inactive currency is refused and leaves the previous default the default', async () => {
    const previous = storedCurrency('XAA', { isDefault: true });
    const h = harness([previous, storedCurrency('XAB', { isActive: false })]);

    await expect(asAdmin(() => h.service.setDefault('XAB'))).rejects.toMatchObject({
      statusCode: 409,
      code: 'DICTIONARY_DEFAULT_ENTRY_INACTIVE',
    });

    expect(previous['isDefault']).toBe(true);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });

  it('a removal records one `currency.delete` entry naming the operator, on the transaction', async () => {
    const h = harness([storedCurrency('XAA', { isDefault: true }), storedCurrency('XAB')]);

    await asAdmin(() => h.service.remove('XAB'));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'currency.delete',
      objectType: 'currency',
      objectId: 'XAB',
      actorAdminUserId: ADMIN_USER,
      stateBefore: { label: 'XAB label' },
      stateAfter: null,
    });
    expect(h.rows.map((r) => r['code'])).toEqual(['XAA']);
    expect(h.writesOutside).toEqual([]);
    expect(h.invalidate).toHaveBeenCalledTimes(1);
  });

  it('removing a code that does not exist writes nothing and records nothing', async () => {
    const h = harness([storedCurrency('XAA')]);

    await asAdmin(() => h.service.remove('XZZ'));

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.rows).toHaveLength(1);
    expect(h.invalidate).not.toHaveBeenCalled();
  });

  it('removing the default currency is refused and records nothing', async () => {
    const h = harness([storedCurrency('XAA', { isDefault: true })]);

    await expect(asAdmin(() => h.service.remove('XAA'))).rejects.toMatchObject({
      statusCode: 409,
      code: 'DICTIONARY_DEFAULT_CANNOT_BE_DEACTIVATED',
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.rows).toHaveLength(1);
  });
});
