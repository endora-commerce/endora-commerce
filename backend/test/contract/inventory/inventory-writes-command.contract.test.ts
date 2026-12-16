import { randomUUID } from 'node:crypto';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { StockLevel } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the writes the inventory admin screens make on this module's
 * own tables are Commands (Constitution XIII): a warehouse's create, update and
 * removal (`warehouse.*`), a warehouse ↔ sales channel assignment's assign,
 * update and unassign (`warehouse_channel.*`), a stock level set
 * (`stock_level.adjust`) and a CSV stock import (`stock_level.bulk_import`).
 * Over HTTP each leaves exactly one audit-log entry about what it wrote, naming
 * the operator, with the request's IP address and user agent
 * (`specs/conventions/audit-state.md` §7).
 *
 * A CSV import is one Command: the file's rows are written on one transaction,
 * so a row the store refuses leaves none of the file applied and no entry.
 *
 * Every warehouse and channel here is this file's own, and entries are read
 * only from the moment the case started, so nothing shared is wiped.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const USER_AGENT = 'inventory-writes-command-test';

describe('inventory writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  let startedAt: Date;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  beforeEach(() => {
    startedAt = new Date();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function entries(objectType: string, objectId?: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(
      AuditLogEntry,
      { objectType, ...(objectId !== undefined ? { objectId } : {}), actedAt: { $gte: startedAt } },
      { orderBy: { actedAt: 'asc' } },
    );
  }

  function call(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: ADMIN,
      headers: { 'user-agent': USER_AGENT },
      ...(payload ? { payload } : {}),
    });
  }

  async function createWarehouse(name: string): Promise<{ id: string; code: string }> {
    const code = `cmd-${randomUUID().slice(0, 8)}`;
    const res = await call('POST', '/api/v1/admin/warehouses', { name, code });
    expect(res.statusCode).toBe(201);
    return { id: (res.json() as { data: { id: string } }).data.id, code };
  }

  async function seedChannel(): Promise<string> {
    const em = h.em().fork();
    const channel = em.create(SalesChannel, {
      code: `cmd-ch-${randomUUID().slice(0, 8)}`,
      name: { pl: 'Command', en: 'Command' },
      languages: ['pl'],
      defaultLanguage: 'pl',
      currencies: ['PLN'],
      defaultCurrency: 'PLN',
    });
    await em.persist(channel).flush();
    return channel.id;
  }

  function expectOperatorEntry(row: AuditLogEntry | undefined): void {
    expect(row?.actorAdminUserId).toBe(TEST_ADMIN_ID);
    expect(row?.ipAddress ?? null).not.toBeNull();
    expect(row?.userAgent ?? null).toBe(USER_AGENT);
  }

  it('a warehouse create, update, deactivation and delete each record one entry', async () => {
    const { id, code } = await createWarehouse('Command North');
    expect((await call('PATCH', `/api/v1/admin/warehouses/${id}`, { name: 'Command North 2' })).statusCode).toBe(200);
    expect((await call('PATCH', `/api/v1/admin/warehouses/${id}`, { active: false })).statusCode).toBe(200);
    expect((await call('DELETE', `/api/v1/admin/warehouses/${id}`)).statusCode).toBe(204);

    const rows = await entries('warehouse', id);
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['warehouse.create', null, { name: 'Command North', code, active: true, description: null }],
      [
        'warehouse.update',
        { name: 'Command North', code, active: true, description: null },
        { name: 'Command North 2', code, active: true, description: null },
      ],
      [
        'warehouse.deactivate',
        { name: 'Command North 2', code, active: true, description: null },
        { name: 'Command North 2', code, active: false, description: null },
      ],
      ['warehouse.delete', { code, name: 'Command North 2', active: false }, {}],
    ]);
    for (const row of rows) expectOperatorEntry(row);
  });

  it('a taken warehouse code is refused and records nothing more', async () => {
    const { id, code } = await createWarehouse('Command Taken');
    const again = await call('POST', '/api/v1/admin/warehouses', { name: 'Command Taken 2', code });
    expect(again.statusCode).toBe(409);

    const rows = await entries('warehouse');
    expect(rows.map((r) => [r.action, r.objectId])).toEqual([['warehouse.create', id]]);
  });

  it('a channel assign, update and unassign each record one entry with the request network details', async () => {
    const first = await createWarehouse('Command Channel A');
    const second = await createWarehouse('Command Channel B');
    const channelId = await seedChannel();
    startedAt = new Date();

    const assignedFirst = await call('POST', `/api/v1/admin/sales-channels/${channelId}/warehouses`, {
      warehouseId: first.id,
      isDefault: true,
    });
    expect(assignedFirst.statusCode).toBe(201);
    const firstId = (assignedFirst.json() as { data: { id: string } }).data.id;
    const assignedSecond = await call('POST', `/api/v1/admin/sales-channels/${channelId}/warehouses`, {
      warehouseId: second.id,
    });
    expect(assignedSecond.statusCode).toBe(201);
    const secondId = (assignedSecond.json() as { data: { id: string } }).data.id;
    const patched = await call('PATCH', `/api/v1/admin/sales-channels/${channelId}/warehouses/${secondId}`, {
      sortOrder: 4,
    });
    expect(patched.statusCode).toBe(200);
    const removed = await call('DELETE', `/api/v1/admin/sales-channels/${channelId}/warehouses/${secondId}`);
    expect(removed.statusCode).toBe(204);

    const firstRows = await entries('warehouse_channel_assignment', firstId);
    expect(firstRows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['warehouse_channel.assign', null, { warehouseId: first.id, salesChannelId: channelId, isDefault: true, sortOrder: 0 }],
    ]);
    const secondRows = await entries('warehouse_channel_assignment', secondId);
    expect(secondRows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['warehouse_channel.assign', null, { warehouseId: second.id, salesChannelId: channelId, isDefault: false, sortOrder: 0 }],
      ['warehouse_channel.update', null, { isDefault: false, sortOrder: 4 }],
      ['warehouse_channel.unassign', { warehouseId: second.id, salesChannelId: channelId, isDefault: false, sortOrder: 4 }, null],
    ]);
    for (const row of [...firstRows, ...secondRows]) expectOperatorEntry(row);
  });

  it('a stock level set records one `stock_level.adjust` entry', async () => {
    const warehouse = await createWarehouse('Command Stock');
    startedAt = new Date();

    const res = await call('PUT', '/api/v1/admin/inventory/levels', {
      productId: SEED_PRODUCT_101_ID,
      warehouseId: warehouse.id,
      onHand: 12,
    });
    expect(res.statusCode).toBe(200);

    const rows = await entries('stock_level', `${SEED_PRODUCT_101_ID}:${warehouse.id}`);
    expect(rows.map((r) => [r.action, r.stateBefore ?? null])).toEqual([['stock_level.adjust', { onHand: 0 }]]);
    expect(rows[0]?.stateAfter).toMatchObject({
      productId: SEED_PRODUCT_101_ID,
      warehouseId: warehouse.id,
      warehouseCode: warehouse.code,
      onHand: 12,
      delta: 12,
    });
    expectOperatorEntry(rows[0]);
  });

  it('a CSV import records one `stock_level.bulk_import` entry for the file', async () => {
    const warehouse = await createWarehouse('Command Import');
    startedAt = new Date();
    const csv = ['sku,onHand', 'EXAMPLE-SIMPLE-001,5', 'EXAMPLE-BLUE-002,7'].join('\n');

    const res = await call('POST', '/api/v1/admin/inventory/import?fileName=stock.csv', {
      csv,
      warehouseId: warehouse.id,
    });
    expect(res.statusCode).toBe(200);

    const rows = (await entries('bulk_operation')).filter((r) => r.action === 'stock_level.bulk_import');
    expect(rows.map((r) => r.stateAfter)).toEqual([
      {
        warehouseId: warehouse.id,
        warehouseCode: warehouse.code,
        fileName: 'stock.csv',
        rowsProcessed: 2,
        rowsSkipped: 0,
        rowsErrored: 0,
      },
    ]);
    expectOperatorEntry(rows[0]);
    expect(await h.em().fork().count(StockLevel, { warehouseId: warehouse.id })).toBe(2);
  });

  it('a CSV import whose later row the store refuses applies none of the file and records nothing', async () => {
    const warehouse = await createWarehouse('Command Import Refused');
    startedAt = new Date();
    // 3 000 000 000 is a well-formed count the `integer` column cannot hold.
    const csv = ['sku,onHand', 'EXAMPLE-SIMPLE-001,5', 'EXAMPLE-BLUE-002,3000000000'].join('\n');

    const res = await call('POST', '/api/v1/admin/inventory/import', { csv, warehouseId: warehouse.id });
    expect(res.statusCode).toBeGreaterThanOrEqual(500);

    expect(await h.em().fork().count(StockLevel, { warehouseId: warehouse.id })).toBe(0);
    expect((await entries('bulk_operation')).filter((r) => r.action === 'stock_level.bulk_import')).toEqual([]);
  });
});
