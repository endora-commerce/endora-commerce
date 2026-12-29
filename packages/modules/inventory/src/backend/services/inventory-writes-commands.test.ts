/**
 * Issue #2474 — an inventory write is a Command (Constitution XIII).
 *
 * The writes the inventory admin screens make on this module's own tables — a
 * warehouse's create, update and removal, a warehouse ↔ sales channel
 * assignment's assign, update and unassign, a stock level set, and a CSV stock
 * import — run through the **real** `CommandBus` here, with a recording audit
 * port and an in-memory EntityManager. The bus writes the one entry, naming the
 * operator, in the write's own transaction; the services write none by hand.
 *
 * `Warehouse`, `WarehouseChannelAssignment` and `StockLevel` are `@GlobalEntity`
 * and are about no tenant-scoped record, so an entry may carry values
 * (`specs/conventions/audit-state.md` §5). The action names, the objects and
 * the recorded state are the ones written by hand before.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { StockLevel } from '../entities/stock-level.entity.js';
import { WarehouseChannelAssignment } from '../entities/warehouse-channel-assignment.entity.js';
import { DEFAULT_WAREHOUSE_CODE, Warehouse } from '../entities/warehouse.entity.js';
import { CsvStockImporter } from './csv-stock-importer.js';
import { StockLevelService } from './stock-level-service.js';
import { WarehouseChannelService } from './warehouse-channel-service.js';
import { WarehouseService } from './warehouse-service.js';

const ADMIN_USER = randomUUID();
const CHANNEL = randomUUID();
const PRODUCT_A = { id: randomUUID(), sku: 'SKU-A' };
const PRODUCT_B = { id: randomUUID(), sku: 'SKU-B' };

type Row = Record<string, unknown>;

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    const actual = row[key] ?? null;
    if (value !== null && typeof value === 'object') {
      if ('$ne' in value) return actual !== (value as { $ne: unknown }).$ne;
      if ('$in' in value) return (value as { $in: unknown[] }).$in.includes(actual);
    }
    return actual === value;
  });
}

/**
 * Two views of the three tables: the Command's transactional `em` (what the
 * bus forks) and the service's own `emFactory()`. Every write made through the
 * second is counted, so a write outside the Command's transaction shows.
 */
function memoryEms(stored: { warehouses?: Row[]; assignments?: Row[]; levels?: Row[] }) {
  const tables = new Map<unknown, Row[]>([
    [Warehouse, [...(stored.warehouses ?? [])]],
    [WarehouseChannelAssignment, [...(stored.assignments ?? [])]],
    [StockLevel, [...(stored.levels ?? [])]],
  ]);
  const writesOutside: string[] = [];
  const failFlush = { when: (): boolean => false };
  const table = (entity: unknown): Row[] => tables.get(entity) ?? [];
  const tableOf = (row: Row): Row[] => table(row.constructor);
  const reads = {
    findOne: async (entity: unknown, where: Row): Promise<Row | null> =>
      table(entity).find((row) => matches(row, where)) ?? null,
    find: async (entity: unknown, where: Row) => table(entity).filter((row) => matches(row, where)),
    count: async (entity: unknown, where: Row) =>
      table(entity).filter((row) => matches(row, where)).length,
    // The totals per product a file reports (#3589); `stock-import-notices.test.ts` in `backend/test` has them.
    execute: async (): Promise<Row[]> => [],
  };
  const write = {
    create: (entity: new () => object, data: Row) => Object.assign(new entity(), data) as Row,
    persist(row: Row) {
      const rows = tableOf(row);
      if (!rows.includes(row)) rows.push(row);
      return this;
    },
    remove(row: Row) {
      const rows = tableOf(row);
      const at = rows.indexOf(row);
      if (at >= 0) rows.splice(at, 1);
      return this;
    },
    nativeDelete: async (entity: unknown, where: Row) => {
      const rows = table(entity);
      const hit = rows.filter((row) => matches(row, where));
      for (const row of hit) rows.splice(rows.indexOf(row), 1);
      return hit.length;
    },
    flush: async () => {
      if (failFlush.when()) throw new Error('write refused by the store');
    },
  };
  const tx = {
    ...reads,
    ...write,
    fork() {
      return this;
    },
    transactional: async <T>(fn: (em: unknown) => Promise<T>): Promise<T> => fn(tx),
  };
  const outside = {
    ...reads,
    create: (entity: new () => object, data: Row) => {
      writesOutside.push('create');
      return write.create(entity, data);
    },
    persist(row: Row) {
      writesOutside.push('persist');
      write.persist.call(this, row);
      return this;
    },
    remove(row: Row) {
      writesOutside.push('remove');
      write.remove.call(this, row);
      return this;
    },
    nativeDelete: async (entity: unknown, where: Row) => {
      writesOutside.push('nativeDelete');
      return write.nativeDelete(entity, where);
    },
    flush: async () => {
      writesOutside.push('flush');
      await write.flush();
    },
  };
  return {
    warehouseRows: table(Warehouse),
    assignmentRows: table(WarehouseChannelAssignment),
    levelRows: table(StockLevel),
    tx,
    outside,
    writesOutside,
    failFlush,
  };
}

function storedWarehouse(code: string, extra: Row = {}): Row {
  return Object.assign(new Warehouse(), { name: `${code} name`, code, ...extra }) as unknown as Row;
}

function storedAssignment(warehouseId: string, extra: Row = {}): Row {
  return Object.assign(new WarehouseChannelAssignment(), {
    warehouseId,
    salesChannelId: CHANNEL,
    ...extra,
  }) as unknown as Row;
}

function storedLevel(productId: string, warehouseId: string, onHand: number): Row {
  return Object.assign(new StockLevel(), { productId, warehouseId, onHand }) as unknown as Row;
}

function harness(stored: Parameters<typeof memoryEms>[0] = {}) {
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
  /** Events the bus dispatches for a Command, on its commit. */
  const busEvents: Array<{ name: string; payload: Row }> = [];
  const events = {
    run: async <T>(fn: () => Promise<T>) => fn(),
    emit: (name: string, payload: Row) => busEvents.push({ name, payload }),
  };
  const bus = new CommandBus({ em: ems.tx } as never, auditPort as never, events as never);
  const run = bus.run.bind(bus);
  /** Events a service emits on the module's own bus, with how many entries stood when it did. */
  const moduleEvents: Array<{ name: string; payload: Row; entriesBefore: number }> = [];
  const emit = (name: string, payload: Row) => moduleEvents.push({ name, payload, entriesBefore: entries.length });
  const validateCountryCode = vi.fn(async () => undefined);
  const products = {
    findById: async (id: string) => [PRODUCT_A, PRODUCT_B].find((p) => p.id === id) ?? null,
    findBySku: async (sku: string) => [PRODUCT_A, PRODUCT_B].find((p) => p.sku === sku) ?? null,
  };
  const em = () => ems.outside as unknown as EntityManager;

  // Each argument answers both the shape it has now and the shape it had in
  // that position before the Commands, so a service still built the old way
  // fails on what it records rather than on a missing method.
  const warehouses = build(
    WarehouseService,
    em,
    { run, validateCountryCode },
    { validateCountryCode, ...handPort },
  );
  const channels = build(WarehouseChannelService, em, { run, ...handPort });
  const levels = build(StockLevelService, em, products, {}, { run, emit }, handPort);
  const importer = build(
    CsvStockImporter,
    Object.assign(em, products),
    { ...products, run },
    { emit },
    { announce: async () => undefined },
  );
  return {
    warehouses,
    channels,
    levels,
    importer,
    entries,
    handWritten,
    busEvents,
    moduleEvents,
    validateCountryCode,
    ...ems,
  };
}

/**
 * Builds a service from positional arguments that answer both its constructor
 * now and the one it had before the Commands, whatever the count.
 */
function build<T>(ctor: abstract new (...args: never[]) => T, ...args: unknown[]): T {
  return Reflect.construct(ctor, args) as T;
}

function asAdmin<T>(fn: () => Promise<T>): Promise<T> {
  return withSystemScopeActingFor(ADMIN_USER, 'inventory command test', fn);
}

describe('a warehouse write is a Command (#2474)', () => {
  it('create records one `warehouse.create` entry naming the operator, on the transaction', async () => {
    const h = harness();

    const created = await asAdmin(() => h.warehouses.create({ name: 'North', code: 'north' }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'warehouse.create',
      objectType: 'warehouse',
      objectId: created.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { name: 'North', code: 'north', active: true, description: null },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.warehouseRows.map((r) => r['code'])).toEqual(['north']);
  });

  it('update records one `warehouse.update` entry with the snapshot before and after', async () => {
    const row = storedWarehouse('north');
    const h = harness({ warehouses: [row] });

    await asAdmin(() => h.warehouses.update(row['id'] as string, { name: 'North 2' }));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'warehouse.update',
      objectType: 'warehouse',
      objectId: row['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { name: 'north name', code: 'north', active: true, description: null },
      stateAfter: { name: 'North 2', code: 'north', active: true, description: null },
    });
    expect(h.writesOutside).toEqual([]);
  });

  it('an active flip alone records `warehouse.deactivate`, then `warehouse.reactivate`', async () => {
    const row = storedWarehouse('north');
    const h = harness({ warehouses: [row] });

    await asAdmin(() => h.warehouses.deactivate(row['id'] as string));
    await asAdmin(() => h.warehouses.reactivate(row['id'] as string));

    expect(h.handWritten).toEqual([]);
    expect(h.entries.map((e) => [e.action, e.objectId, e.stateBefore, e.stateAfter])).toEqual([
      [
        'warehouse.deactivate',
        row['id'],
        { name: 'north name', code: 'north', active: true, description: null },
        { name: 'north name', code: 'north', active: false, description: null },
      ],
      [
        'warehouse.reactivate',
        row['id'],
        { name: 'north name', code: 'north', active: false, description: null },
        { name: 'north name', code: 'north', active: true, description: null },
      ],
    ]);
    expect(h.writesOutside).toEqual([]);
  });

  it('delete records one `warehouse.delete` entry and drops the non-default assignments with it', async () => {
    const row = storedWarehouse('north');
    const h = harness({ warehouses: [row], assignments: [storedAssignment(row['id'] as string)] });

    await asAdmin(() => h.warehouses.delete(row['id'] as string));

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'warehouse.delete',
      objectType: 'warehouse',
      objectId: row['id'],
      actorAdminUserId: ADMIN_USER,
      stateBefore: { code: 'north', name: 'north name', active: true },
      stateAfter: {},
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.warehouseRows).toEqual([]);
    expect(h.assignmentRows).toEqual([]);
  });

  it('a refused write (an unknown warehouse, the Default one) changes nothing and records nothing', async () => {
    const fallback = storedWarehouse(DEFAULT_WAREHOUSE_CODE);
    const h = harness({ warehouses: [fallback] });

    await expect(asAdmin(() => h.warehouses.update(randomUUID(), { name: 'Ghost' }))).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(asAdmin(() => h.warehouses.delete(fallback['id'] as string))).rejects.toMatchObject({
      statusCode: 409,
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.warehouseRows).toHaveLength(1);
  });
});

describe('a warehouse ↔ sales channel assignment write is a Command (#2474)', () => {
  it('assign records one `warehouse_channel.assign` entry about the new row, none about the default it demoted', async () => {
    const first = storedWarehouse('north');
    const second = storedWarehouse('south');
    const current = storedAssignment(first['id'] as string, { isDefault: true });
    const h = harness({ warehouses: [first, second], assignments: [current] });

    const assigned = await asAdmin(() =>
      h.channels.assign(CHANNEL, { warehouseId: second['id'] as string, isDefault: true, sortOrder: 2 }),
    );

    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'warehouse_channel.assign',
      objectType: 'warehouse_channel_assignment',
      objectId: assigned.id,
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: { warehouseId: second['id'], salesChannelId: CHANNEL, isDefault: true, sortOrder: 2 },
    });
    expect(h.writesOutside).toEqual([]);
    expect(current['isDefault']).toBe(false);
    expect(h.assignmentRows.filter((r) => r['isDefault']).map((r) => r['id'])).toEqual([assigned.id]);
  });

  it('assigning an already assigned warehouse records its entry against the existing row', async () => {
    const first = storedWarehouse('north');
    const current = storedAssignment(first['id'] as string, { isDefault: true });
    const h = harness({ warehouses: [first], assignments: [current] });

    const assigned = await asAdmin(() =>
      h.channels.assign(CHANNEL, { warehouseId: first['id'] as string, sortOrder: 5 }),
    );

    expect(assigned.id).toBe(current['id']);
    expect(h.handWritten).toEqual([]);
    expect(h.entries.map((e) => [e.action, e.objectId, e.stateAfter])).toEqual([
      [
        'warehouse_channel.assign',
        current['id'],
        { warehouseId: first['id'], salesChannelId: CHANNEL, isDefault: true, sortOrder: 5 },
      ],
    ]);
    expect(h.assignmentRows).toHaveLength(1);
  });

  it('patch records one `warehouse_channel.update` entry; unassign one `warehouse_channel.unassign`', async () => {
    const first = storedWarehouse('north');
    const second = storedWarehouse('south');
    const defaultRow = storedAssignment(first['id'] as string, { isDefault: true });
    const other = storedAssignment(second['id'] as string, { sortOrder: 1 });
    const h = harness({ warehouses: [first, second], assignments: [defaultRow, other] });

    await asAdmin(() => h.channels.patch(CHANNEL, other['id'] as string, { sortOrder: 7 }));
    await asAdmin(() => h.channels.unassign(CHANNEL, other['id'] as string));

    expect(h.handWritten).toEqual([]);
    expect(h.entries.map((e) => [e.action, e.objectType, e.objectId, e.stateBefore, e.stateAfter])).toEqual([
      ['warehouse_channel.update', 'warehouse_channel_assignment', other['id'], null, { isDefault: false, sortOrder: 7 }],
      [
        'warehouse_channel.unassign',
        'warehouse_channel_assignment',
        other['id'],
        { warehouseId: second['id'], salesChannelId: CHANNEL, isDefault: false, sortOrder: 7 },
        null,
      ],
    ]);
    for (const entry of h.entries) expect(entry.actorAdminUserId).toBe(ADMIN_USER);
    expect(h.writesOutside).toEqual([]);
    expect(h.assignmentRows.map((r) => r['id'])).toEqual([defaultRow['id']]);
  });

  it('a refused write (demoting the default, unassigning the last warehouse) records nothing', async () => {
    const first = storedWarehouse('north');
    const only = storedAssignment(first['id'] as string, { isDefault: true });
    const h = harness({ warehouses: [first], assignments: [only] });

    await expect(
      asAdmin(() => h.channels.patch(CHANNEL, only['id'] as string, { isDefault: false })),
    ).rejects.toMatchObject({ statusCode: 409 });
    await expect(asAdmin(() => h.channels.unassign(CHANNEL, only['id'] as string))).rejects.toMatchObject({
      statusCode: 409,
    });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(only['isDefault']).toBe(true);
    expect(h.assignmentRows).toHaveLength(1);
  });
});

describe('a stock level set is a Command (#2474)', () => {
  it('records one `stock_level.adjust` entry and dispatches `inventory.adjusted.v1` on the commit', async () => {
    const warehouse = storedWarehouse('north');
    const level = storedLevel(PRODUCT_A.id, warehouse['id'] as string, 4);
    const h = harness({ warehouses: [warehouse], levels: [level] });

    const result = await asAdmin(() =>
      h.levels.setOnHand({ productId: PRODUCT_A.id, warehouseId: warehouse['id'] as string, onHand: 10 }),
    );

    expect(result).toMatchObject({ before: 4, after: 10 });
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'stock_level.adjust',
      objectType: 'stock_level',
      objectId: `${PRODUCT_A.id}:${warehouse['id']}`,
      actorAdminUserId: ADMIN_USER,
      stateBefore: { onHand: 4 },
      stateAfter: {
        productId: PRODUCT_A.id,
        productSku: 'SKU-A',
        warehouseId: warehouse['id'],
        warehouseCode: 'north',
        onHand: 10,
        delta: 6,
      },
    });
    expect(h.writesOutside).toEqual([]);
    expect(level['onHand']).toBe(10);
    expect(h.moduleEvents).toEqual([]);
    expect(h.busEvents).toHaveLength(1);
    expect(h.busEvents[0]).toMatchObject({
      name: 'inventory.adjusted.v1',
      payload: { productId: PRODUCT_A.id, warehouseId: warehouse['id'], variantId: null, before: 4, after: 10 },
    });
  });

  it('a set to the same quantity records nothing and dispatches nothing', async () => {
    const warehouse = storedWarehouse('north');
    const h = harness({ warehouses: [warehouse], levels: [storedLevel(PRODUCT_A.id, warehouse['id'] as string, 4)] });

    await asAdmin(() =>
      h.levels.setOnHand({ productId: PRODUCT_A.id, warehouseId: warehouse['id'] as string, onHand: 4 }),
    );

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.busEvents).toEqual([]);
    expect(h.moduleEvents).toEqual([]);
  });

  it('an unknown warehouse is refused, and nothing is written or recorded', async () => {
    const h = harness();

    await expect(
      asAdmin(() => h.levels.setOnHand({ productId: PRODUCT_A.id, warehouseId: randomUUID(), onHand: 3 })),
    ).rejects.toMatchObject({ statusCode: 404 });

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.levelRows).toEqual([]);
  });
});

describe('a CSV stock import is one Command (#2474)', () => {
  const CSV = ['sku,onHand', 'SKU-A,5', 'SKU-B,7', 'SKU-MISSING,1', 'SKU-A,-2'].join('\n');

  it('records one `stock_level.bulk_import` entry for the file, every write on its transaction', async () => {
    const warehouse = storedWarehouse('north');
    const h = harness({ warehouses: [warehouse], levels: [storedLevel(PRODUCT_A.id, warehouse['id'] as string, 5)] });

    const result = await asAdmin(() =>
      h.importer.run({ csv: CSV, warehouseId: warehouse['id'] as string, fileName: 'stock.csv' }),
    );

    expect(result).toEqual({
      rowsRead: 4,
      rowsApplied: 2,
      rowsSkipped: 2,
      errors: [
        { row: 4, sku: 'SKU-MISSING', reason: 'product_not_found' },
        { row: 5, sku: 'SKU-A', reason: 'invalid_quantity' },
      ],
    });
    expect(h.handWritten).toEqual([]);
    expect(h.entries).toHaveLength(1);
    expect(h.entries[0]).toMatchObject({
      action: 'stock_level.bulk_import',
      objectType: 'bulk_operation',
      actorAdminUserId: ADMIN_USER,
      stateBefore: null,
      stateAfter: {
        warehouseId: warehouse['id'],
        warehouseCode: 'north',
        fileName: 'stock.csv',
        rowsProcessed: 2,
        rowsSkipped: 2,
        rowsErrored: 2,
      },
    });
    expect(h.writesOutside).toEqual([]);
    expect(h.levelRows.map((r) => [r['productId'], r['onHand']])).toEqual([
      [PRODUCT_A.id, 5],
      [PRODUCT_B.id, 7],
    ]);
    // One event per level that changed, dispatched once the file's entry is recorded.
    expect(h.moduleEvents.map((e) => [e.name, e.payload['productId'], e.payload['before'], e.payload['after'], e.entriesBefore])).toEqual([
      ['inventory.adjusted.v1', PRODUCT_B.id, 0, 7, 1],
    ]);
  });

  it('a store failure on a later row leaves the file unrecorded and dispatches nothing', async () => {
    const warehouse = storedWarehouse('north');
    const h = harness({ warehouses: [warehouse] });
    let flushes = 0;
    h.failFlush.when = () => ++flushes > 1;

    await expect(
      asAdmin(() => h.importer.run({ csv: CSV, warehouseId: warehouse['id'] as string })),
    ).rejects.toThrow('write refused by the store');

    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.moduleEvents).toEqual([]);
    expect(h.writesOutside).toEqual([]);
  });

  it('a dry run writes nothing and records nothing', async () => {
    const warehouse = storedWarehouse('north');
    const h = harness({ warehouses: [warehouse] });

    const result = await asAdmin(() =>
      h.importer.run({ csv: CSV, warehouseId: warehouse['id'] as string, dryRun: true }),
    );

    expect(result.rowsApplied).toBe(2);
    expect(h.entries).toEqual([]);
    expect(h.handWritten).toEqual([]);
    expect(h.levelRows).toEqual([]);
    expect(h.moduleEvents).toEqual([]);
  });
});
