/**
 * Issue #2474 — a sales channel's lifecycle writes are Commands
 * (Constitution XIII).
 *
 * `POST /:code/deactivate`, `POST /:code/activate` and `DELETE /:code` run
 * through the **real** `CommandBus` here, with a recording audit port and an
 * in-memory EntityManager. The bus writes the one
 * `sales_channel.lifecycle.changed` entry, naming the operator, in the write's
 * own transaction; the service writes none by hand. A delete's rebind of the
 * entities it would orphan runs on that same transaction.
 *
 * A `SalesChannel` is `@GlobalEntity`, so its entry may carry values
 * (`specs/conventions/audit-state.md` §5): the channel code and the rebind
 * count, as before.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { DictionaryValidator, SalesChannelAttributionRegistryPort } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { SalesChannelsService } from './sales-channels.service.js';

const ADMIN_USER = randomUUID();
const TX = Symbol('command transaction');
const BRIDGE = { entityType: 'product', table: 'product_sales_channels', entityIdColumn: 'product_id' };

type Row = Record<string, unknown>;

interface Statement {
  sql: string;
  params: unknown[];
  transaction: unknown;
}

function channelRow(code: string, extra: Row = {}): Row {
  return {
    id: randomUUID(),
    code,
    name: { en: code },
    languages: ['en'],
    defaultLanguage: 'en',
    currencies: ['PLN'],
    defaultCurrency: 'PLN',
    active: true,
    status: 'active',
    systemDefault: false,
    version: 1,
    ...extra,
  };
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => row[key] === value);
}

/**
 * Two views of one table: the Command's transactional `em` (what the bus
 * forks) and the service's own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows. A
 * statement is a write unless it is a `select`.
 */
function memoryEms(stored: Row[], orphans: string[]) {
  const rows: Row[] = [...stored];
  const writesOutside: string[] = [];
  const statements: Statement[] = [];
  const findOne = async (_entity: unknown, where: Row): Promise<Row | null> =>
    rows.find((row) => matches(row, where)) ?? null;
  const execute = (transaction: unknown, outside: boolean) =>
    async (sql: string, params: unknown[], _mode?: string, ctx?: unknown): Promise<unknown> => {
      const isRead = sql.trimStart().toLowerCase().startsWith('select');
      if (outside && !isRead) writesOutside.push('execute');
      statements.push({ sql, params, transaction: ctx ?? transaction });
      if (isRead && sql.includes(`"${BRIDGE.table}"`)) return orphans.map((entityId) => ({ entity_id: entityId }));
      return [];
    };
  const remove = (row: Row) => {
    const at = rows.indexOf(row);
    if (at >= 0) rows.splice(at, 1);
  };
  const tx = {
    findOne,
    persist() {
      return this;
    },
    remove(row: Row) {
      remove(row);
      return this;
    },
    flush: async () => undefined,
    getConnection: () => ({ execute: execute(TX, false) }),
    getTransactionContext: () => TX,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    findOne,
    findAndCount: async () => [rows, rows.length],
    persist(row: Row) {
      writesOutside.push('persist');
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(row: Row) {
      writesOutside.push('remove');
      remove(row);
      return this;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
    getConnection: () => ({ execute: execute(undefined, true) }),
    getTransactionContext: () => undefined,
  };
  return { rows, tx, outside, writesOutside, statements };
}

function harness(stored: Row[], options: { orphans?: string[] } = {}) {
  const ems = memoryEms(stored, options.orphans ?? []);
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
  const cache = { invalidateAfterWrite: vi.fn(async () => 1), invalidateAllAfterWrite: vi.fn(async () => 1) };
  const accessCache = { invalidateAfterWrite: vi.fn(async () => 1), invalidateAllAfterWrite: vi.fn(async () => 1) };
  const attributions = { countForChannel: vi.fn(async () => []) };
  const service = new SalesChannelsService(
    () => ems.outside as unknown as EntityManager,
    events as never,
    {} as DictionaryValidator,
    attributions as unknown as SalesChannelAttributionRegistryPort,
    { list: () => [BRIDGE] },
    bus,
    cache as never,
    accessCache as never,
    undefined,
    // Spec 202 — the system default is not governed, so product orphans may be rebound onto it.
    { isGoverned: async () => null, admissionRefusals: async () => [] },
  );
  return { service, entries, handWritten, events, cache, accessCache, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'sales channel lifecycle command test', fn);
}

describe('a sales channel lifecycle write is a Command (#2474)', () => {
  it('a deactivation records one entry naming the operator, on the transaction', async () => {
    const channel = channelRow('b2b');
    const h = harness([channelRow('default', { systemDefault: true }), channel]);

    const result = await asAdmin(() => h.service.deactivate('b2b'));

    expect(result).toMatchObject({ code: 'b2b', active: false, status: 'inactive', version: 2 });
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'sales_channel.lifecycle.changed',
        objectType: 'sales_channel',
        objectId: channel['id'],
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { action: 'deactivated', channelCode: 'b2b' },
      }),
    ]);
    expect(h.writesOutside).toEqual([]);
    expect(h.cache.invalidateAfterWrite).toHaveBeenCalledWith('b2b');
    expect(h.events.emit).toHaveBeenCalledWith(
      'sales_channels.lifecycle_changed',
      expect.objectContaining({ channelCode: 'b2b', invalidateAll: false }),
    );
  });

  it('an activation records one entry naming the operator, on the transaction', async () => {
    const channel = channelRow('b2b', { active: false, status: 'inactive', version: 3 });
    const h = harness([channel]);

    const result = await asAdmin(() => h.service.activate('b2b'));

    expect(result).toMatchObject({ code: 'b2b', active: true, status: 'active', version: 4 });
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'sales_channel.lifecycle.changed',
        objectId: channel['id'],
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { action: 'activated', channelCode: 'b2b' },
      }),
    ]);
    expect(h.writesOutside).toEqual([]);
  });

  it('a deactivation of an inactive channel and an activation of an active one write and record nothing', async () => {
    const h = harness([channelRow('off', { active: false, status: 'inactive' }), channelRow('on')]);

    await asAdmin(() => h.service.deactivate('off'));
    await asAdmin(() => h.service.activate('on'));

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.events.emit).not.toHaveBeenCalled();
  });

  it('deactivating the system default is refused and records nothing', async () => {
    const h = harness([channelRow('default', { systemDefault: true })]);

    await expect(asAdmin(() => h.service.deactivate('default'))).rejects.toMatchObject({ statusCode: 422 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });

  it('a delete rebinds what it would orphan and removes the channel on the transaction, with one entry', async () => {
    const fallback = channelRow('default', { systemDefault: true });
    const channel = channelRow('b2b');
    const orphan = randomUUID();
    const h = harness([fallback, channel], { orphans: [orphan] });

    await asAdmin(() => h.service.delete('b2b', { fallbackToDefault: true }));

    expect(h.rows.map((r) => r['code'])).toEqual(['default']);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toEqual([
      expect.objectContaining({
        action: 'sales_channel.lifecycle.changed',
        objectType: 'sales_channel',
        objectId: channel['id'],
        actorAdminUserId: ADMIN_USER,
        stateBefore: null,
        stateAfter: { action: 'deleted', channelCode: 'b2b', rebindCount: 1 },
      }),
    ]);
    const rebinds = h.statements.filter((s) => s.sql.trimStart().startsWith('insert'));
    expect(rebinds).toEqual([
      expect.objectContaining({ params: [fallback['id'], orphan], transaction: TX }),
    ]);
    // The orphan question is asked on the same transaction as the rebind it decides.
    for (const s of h.statements) expect(s.transaction).toBe(TX);
    expect(h.writesOutside).toEqual([]);
    expect(h.accessCache.invalidateAllAfterWrite).toHaveBeenCalledTimes(1);
    expect(h.cache.invalidateAllAfterWrite).toHaveBeenCalledTimes(1);
  });

  it('a delete that would orphan an entity without the fallback is refused, writes nothing and records nothing', async () => {
    const h = harness([channelRow('default', { systemDefault: true }), channelRow('b2b')], {
      orphans: [randomUUID()],
    });

    await expect(asAdmin(() => h.service.delete('b2b'))).rejects.toMatchObject({ statusCode: 422 });

    expect(h.rows.map((r) => r['code'])).toEqual(['default', 'b2b']);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
    expect(h.statements.filter((s) => s.sql.trimStart().startsWith('insert'))).toEqual([]);
  });

  it('deleting the system default or an unknown channel is refused and records nothing', async () => {
    const h = harness([channelRow('default', { systemDefault: true })]);

    await expect(asAdmin(() => h.service.delete('default'))).rejects.toMatchObject({ statusCode: 422 });
    await expect(asAdmin(() => h.service.delete('missing'))).rejects.toMatchObject({ statusCode: 404 });

    expect(h.rows).toHaveLength(1);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
  });
});
