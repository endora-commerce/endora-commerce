/**
 * Issue #2474 — a tax rule write is a Command (Constitution XIII).
 *
 * `PUT /api/v1/admin/taxes/:code` and `DELETE /api/v1/admin/taxes/:id` run
 * `tax.upsert` and `tax.delete` through the **real** `CommandBus` here, with a
 * recording audit port and an in-memory EntityManager. The bus writes the one
 * entry, naming the operator, in the write's own transaction; the service
 * writes none by hand.
 *
 * A `Tax` is `@GlobalEntity` and is about no tenant-scoped record, so its
 * entry may carry values (`specs/conventions/audit-state.md` §5): the code and
 * the rate, as before.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Tax } from '../entities/tax.entity.js';
import { TaxService } from './tax-service.js';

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
  const tx = {
    findOne,
    find: async (_entity: unknown, where: Row) => rows.filter((row) => matches(row, where)),
    create: (entity: new () => object, data: Row) => {
      const row = Object.assign(new entity(), data) as Row;
      rows.push(row);
      return row;
    },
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
    find: tx.find,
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
    nativeUpdate: async () => {
      writesOutside.push('nativeUpdate');
      return 0;
    },
    flush: async () => {
      writesOutside.push('flush');
    },
    getConnection: () => ({
      execute: async () => {
        writesOutside.push('execute');
        return [];
      },
    }),
  };
  return { rows, tx, outside, writesOutside };
}

function storedTax(code: string, extra: Row = {}): Row {
  return Object.assign(new Tax(), {
    id: randomUUID(),
    code,
    name: `${code} name`,
    rate: '0.2300',
    country: null,
    productType: null,
    appliesToVatStatuses: [],
    isDefault: false,
    priority: 0,
    ...extra,
  }) as unknown as Row;
}

function harness(stored: Row[] = [], bind: () => Promise<unknown> = async () => ({ changed: true })) {
  const ems = memoryEms(stored);
  const entries: RecordAuditInput[] = [];
  const handWritten: RecordAuditInput[] = [];
  // The order the Command's steps ran in: the bind, then the bus's own entry.
  const steps: string[] = [];
  const auditPort = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      steps.push('entry');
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
  // It answers both shapes, so a write that still records by hand is counted in
  // `handWritten` rather than failing on a missing method.
  const commandBus = { run: bus.run.bind(bus), record: auditPort.record, recordWithin: auditPort.recordWithin };
  const membership = {
    bindToDefaultIfEmpty: vi.fn(async (..._args: unknown[]) => {
      steps.push('bind');
      return bind();
    }),
  };
  const service = new TaxService(
    () => ems.outside as unknown as EntityManager,
    commandBus as never,
    membership as never,
  );
  return { service, entries, handWritten, membership, steps, ...ems };
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'taxes command test', fn);
}

describe('a tax rule write is a Command (#2474)', () => {
  it('a new rule records one `tax.upsert` entry naming the operator, on the transaction', async () => {
    const h = harness();

    const row = await asAdmin(() => h.service.upsertByCode({ code: 'pl_std', name: 'PL standard', rate: 0.23 }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'tax.upsert',
      objectType: 'tax',
      objectId: row.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { code: 'pl_std', rate: '0.23' },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.rows.map((r) => r['code'])).toEqual(['pl_std']);
  });

  it('a new rule is bound to the default sales channel once, on the Command transaction, naming the operator (#2542)', async () => {
    const h = harness();

    const row = await asAdmin(() => h.service.upsertByCode({ code: 'pl_std', name: 'PL standard', rate: 0.23 }));

    expect(h.membership.bindToDefaultIfEmpty).toHaveBeenCalledTimes(1);
    expect(h.membership.bindToDefaultIfEmpty).toHaveBeenCalledWith('tax', row.id, {
      em: h.tx,
      actorAdminUserId: ADMIN_USER,
    });
    // Inside the Command: before the bus records the rule's entry and commits.
    expect(h.steps).toEqual(['bind', 'entry']);
  });

  it('a bind that fails fails the create, and the bus records no entry (#2542)', async () => {
    const h = harness([], async () => {
      throw new Error('test: no system-default sales channel');
    });

    await expect(
      asAdmin(() => h.service.upsertByCode({ code: 'pl_std', name: 'PL standard', rate: 0.23 })),
    ).rejects.toThrow('no system-default sales channel');

    expect(h.membership.bindToDefaultIfEmpty).toHaveBeenCalledTimes(1);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });

  it('a change to a stored rule records one entry against that rule, and binds nothing', async () => {
    const existing = storedTax('pl_std');
    const h = harness([existing]);

    const row = await asAdmin(() =>
      h.service.upsertByCode({ code: 'pl_std', name: 'PL standard', rate: 0.08, priority: 5 }),
    );

    expect(row.id).toBe(existing['id']);
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'tax.upsert',
      objectType: 'tax',
      objectId: existing['id'],
      actorAdminUserId: ADMIN_USER,
      stateAfter: { code: 'pl_std', rate: '0.08' },
    });
    expect(h.rows[0]).toMatchObject({ rate: '0.08', priority: 5 });
    expect(h.writesOutside).toEqual([]);
    expect(h.membership.bindToDefaultIfEmpty).not.toHaveBeenCalled();
  });

  it('a new default rule clears the previous default on the Command transaction', async () => {
    const previous = storedTax('old_default', { isDefault: true });
    const h = harness([previous]);

    await asAdmin(() => h.service.upsertByCode({ code: 'new_default', name: 'New', rate: 0.2, isDefault: true }));

    expect(previous['isDefault']).toBe(false);
    expect(h.rows.filter((r) => r['isDefault']).map((r) => r['code'])).toEqual(['new_default']);
    expect(h.writesOutside).toEqual([]);
    expect(h.entries.map((e) => e.action)).toEqual(['tax.upsert']);
  });

  it('a removal records one `tax.delete` entry naming the operator, on the transaction', async () => {
    const existing = storedTax('pl_std');
    const h = harness([existing]);

    await asAdmin(() => h.service.remove(existing['id'] as string));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'tax.delete',
      objectType: 'tax',
      objectId: existing['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { code: 'pl_std' },
      stateAfter: null,
    });
    expect(h.rows).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });

  it('removing a rule that does not exist writes nothing and records nothing', async () => {
    const h = harness([storedTax('pl_std')]);

    await asAdmin(() => h.service.remove(randomUUID()));
    await asAdmin(() => h.service.remove('not-a-uuid'));

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.rows).toHaveLength(1);
  });
});
