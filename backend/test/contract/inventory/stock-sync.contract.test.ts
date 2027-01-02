import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  ERROR_CODES,
  stockSyncBatchResultSchema,
  stockSyncStartedSchema,
  stockSyncSummarySchema,
  type StockSyncSummary,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';

/**
 * `specs/219-erp-stock-sync/` — the full stock synchronisation an ERP pushes
 * through `/api/v1/external/inventory/stock-syncs`
 * (`contracts/stock-sync-api.md`), end to end over HTTP against PostgreSQL.
 *
 * Every case but the order cases runs in a warehouse of its own, created for
 * it, so a completion — which sets every product-level row of its warehouse —
 * cannot reach another case's rows. The order cases need placement to
 * allocate, which it does in the Default warehouse, so they synchronise that
 * one and always name `SEED_PRODUCT_101_ID` with plenty of stock.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const BUYER = { cookies: { b2b_session: 'stub-customer-session' } };
const DEFAULT_WAREHOUSE_ID = '00000000-0000-4000-8000-00000000d017';
const BASE = '/api/v1/external/inventory/stock-syncs';

interface ProductRef {
  sku: string;
  id: string;
}

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

describe('ERP stock synchronisation (spec 219)', () => {
  let h: BackendServerHandle;
  let token: string;
  /** A snapshot instant that only moves forward, so FR-008's "later than the last" holds per warehouse. */
  let clock = Date.now() - 50 * 60_000;
  const nextSnapshot = (): string => {
    clock += 1000;
    return new Date(clock).toISOString();
  };

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];

  const call = (
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    payload?: unknown,
    bearer: string | null = token,
  ) =>
    h.app.inject({
      method,
      url,
      headers: bearer ? { authorization: `Bearer ${bearer}` } : {},
      ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}),
    });

  async function mint(scopes: string[]): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      payload: { name: `stock sync ${randomUUID().slice(0, 6)}`, scopes },
      cookies: ADMIN,
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { bearerToken: string } }).data.bearerToken;
  }

  async function createWarehouse(): Promise<{ id: string; code: string }> {
    const code = `sync-${randomUUID().slice(0, 8)}`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/warehouses',
      payload: { name: `Sync ${code}`, code },
      cookies: ADMIN,
    });
    expect(res.statusCode, res.body).toBe(201);
    return { id: (res.json() as { data: { id: string } }).data.id, code };
  }

  /** `count` fresh products; answers their SKUs and ids in order. */
  async function createProducts(count: number): Promise<Array<{ sku: string; id: string }>> {
    const tag = randomUUID().slice(0, 8).toUpperCase();
    return sql<{ sku: string; id: string }>(
      `insert into "products" ("id", "sku", "slug", "type", "status", "name", "description", "created_at", "updated_at")
       select gen_random_uuid(), 'SYNC-' || ? || '-' || lpad(g::text, 5, '0'), 'sync-' || lower(?) || '-' || g,
              'simple', 'active', 'Stock sync product', null, now(), now()
         from generate_series(1, ?) g
       returning "sku", "id"`,
      [tag, tag, count],
    ).then((rows) => rows.sort((a, b) => a.sku.localeCompare(b.sku)));
  }

  async function setLevel(productId: string, warehouseId: string, onHand: number, reserved = 0, variantId: string | null = null) {
    await sql(
      `insert into "stock_levels" ("id", "product_id", "variant_id", "warehouse_id", "on_hand", "reserved", "created_at", "updated_at")
       values (gen_random_uuid(), ?, ?, ?, ?, ?, now(), now())`,
      [productId, variantId, warehouseId, onHand, reserved],
    );
  }

  async function level(
    productId: string,
    warehouseId: string,
    variantId: string | null = null,
  ): Promise<{ on_hand: number; reserved: number } | null> {
    const rows = await sql<{ on_hand: number; reserved: number }>(
      `select "on_hand", "reserved" from "stock_levels"
        where "product_id" = ? and "warehouse_id" = ? and "variant_id" is not distinct from ?`,
      [productId, warehouseId, variantId],
    );
    return rows[0] ?? null;
  }

  async function start(body: Record<string, unknown> = {}): Promise<string> {
    const res = await call('POST', BASE, { snapshotAt: nextSnapshot(), ...body });
    expect(res.statusCode, res.body).toBe(201);
    return stockSyncStartedSchema.parse((res.json() as { data: unknown }).data).syncId;
  }

  async function batch(syncId: string, n: number, items: Array<{ sku: string; quantity: number }>) {
    return call('PUT', `${BASE}/${syncId}/batches/${n}`, { items });
  }

  async function complete(syncId: string, batchCount: number) {
    return call('POST', `${BASE}/${syncId}/complete`, { batchCount });
  }

  async function completed(syncId: string, batchCount: number): Promise<StockSyncSummary> {
    const res = await complete(syncId, batchCount);
    expect(res.statusCode, res.body).toBe(200);
    return stockSyncSummarySchema.parse((res.json() as { data: unknown }).data);
  }

  const errorOf = (res: { json(): unknown }): ErrorBody['error'] => (res.json() as ErrorBody).error;

  beforeAll(async () => {
    h = await setupBackendServer();
    token = await mint(['inventory:write']);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  describe('a full synchronisation in batches (US1)', () => {
    it('applies batches sent out of order on completion, zeroes what was left out, and touches nothing else', async () => {
      const warehouse = await createWarehouse();
      const other = await createWarehouse();
      const products = await createProducts(7);
      const [a, b, c, d, e, omitted, fresh] = products as [
        { sku: string; id: string },
        { sku: string; id: string },
        { sku: string; id: string },
        { sku: string; id: string },
        { sku: string; id: string },
        { sku: string; id: string },
        { sku: string; id: string },
      ];
      for (const p of [a, b, c, d, e, omitted]) await setLevel(p.id, warehouse.id, 5);
      await setLevel(omitted.id, other.id, 9);
      const variantId = randomUUID();
      await setLevel(a.id, warehouse.id, 3, 0, variantId);

      const events: Array<{ productId: string; before: number; after: number }> = [];
      const off = h.eventBus.on('inventory.adjusted.v1' as never, ((payload: { productId: string; before: number; after: number }) => {
        if (products.some((p) => p.id === payload.productId)) events.push(payload);
      }) as never);

      const syncId = await start({ warehouseCode: warehouse.code });
      const third = await batch(syncId, 3, [{ sku: fresh.sku, quantity: 12 }]);
      expect(third.statusCode, third.body).toBe(200);
      expect(third.headers['cache-control']).toBe('private, no-store');
      expect(stockSyncBatchResultSchema.parse((third.json() as { data: unknown }).data)).toEqual({
        syncId,
        batchNumber: 3,
        received: 1,
        recognised: 1,
        unknownSkus: [],
      });
      expect((await batch(syncId, 1, [{ sku: a.sku, quantity: 10 }, { sku: b.sku, quantity: 5 }])).statusCode).toBe(200);
      expect((await batch(syncId, 2, [{ sku: c.sku, quantity: 0 }, { sku: d.sku, quantity: 7 }, { sku: e.sku, quantity: 1 }])).statusCode).toBe(200);

      // FR-003 — staged, not applied.
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 5 });

      const summary = await completed(syncId, 3);
      expect(summary).toMatchObject({
        syncId,
        status: 'completed',
        warehouseCode: warehouse.code,
        sourceSystem: null,
        receivedBatches: [1, 2, 3],
        counts: { received: 6, recognised: 6, unknown: 0, changed: 5, zeroed: 1, releasedAllocations: 0 },
        unknownSkus: [],
      });
      expect(summary.completedAt).not.toBeNull();

      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 10 });
      expect(await level(b.id, warehouse.id)).toMatchObject({ on_hand: 5 });
      expect(await level(c.id, warehouse.id)).toMatchObject({ on_hand: 0 });
      expect(await level(d.id, warehouse.id)).toMatchObject({ on_hand: 7 });
      expect(await level(e.id, warehouse.id)).toMatchObject({ on_hand: 1 });
      expect(await level(fresh.id, warehouse.id)).toMatchObject({ on_hand: 12, reserved: 0 });
      // FR-005a — left out means 0.
      expect(await level(omitted.id, warehouse.id)).toMatchObject({ on_hand: 0 });
      // Another warehouse and a variant level are not this synchronisation's.
      expect(await level(omitted.id, other.id)).toMatchObject({ on_hand: 9 });
      expect(await level(a.id, warehouse.id, variantId)).toMatchObject({ on_hand: 3 });

      // FR-022 — one event per level that changed (b stayed at 5). Emitted after
      // the commit, fire-and-forget: a level that crosses zero reaches the
      // back-in-stock and low-stock handlers first, so wait for all six.
      await vi.waitFor(() => expect(events).toHaveLength(6), { timeout: 10_000 });
      off();
      expect(events.map((ev) => [ev.productId, ev.before, ev.after]).sort()).toEqual(
        [
          [a.id, 5, 10],
          [c.id, 5, 0],
          [d.id, 5, 7],
          [e.id, 5, 1],
          [fresh.id, 0, 12],
          [omitted.id, 5, 0],
        ].sort(),
      );

      // FR-021 — one audit entry, counts and no rows.
      const entries = (await h.auditLogService.query({ action: 'stock_sync.complete', objectId: syncId })) as unknown as Array<{
        stateAfter: Record<string, unknown>;
      }>;
      expect(entries).toHaveLength(1);
      expect(entries[0]!.stateAfter).toMatchObject({
        syncId,
        warehouseCode: warehouse.code,
        batchCount: 3,
        received: 6,
        recognised: 6,
        unknown: 0,
        changed: 5,
        zeroed: 1,
        releasedAllocations: 0,
      });
      expect(JSON.stringify(entries[0]!.stateAfter)).not.toContain(a.sku);

      // FR-025 — the staged items went with the session.
      expect(await sql(`select 1 from "stock_sync_items" where "sync_id" = ?`, [syncId])).toHaveLength(0);
    });

    it('opens no row for a product that never had one and is synchronised at 0', async () => {
      const warehouse = await createWarehouse();
      const [kept, none] = (await createProducts(2)) as [{ sku: string; id: string }, { sku: string; id: string }];
      await setLevel(kept.id, warehouse.id, 1);
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: kept.sku, quantity: 4 }, { sku: none.sku, quantity: 0 }]);
      await completed(syncId, 1);
      expect(await level(none.id, warehouse.id)).toBeNull();
    });

    it('replaces a batch that is sent again (FR-002)', async () => {
      const warehouse = await createWarehouse();
      const [a, b] = (await createProducts(2)) as [{ sku: string; id: string }, { sku: string; id: string }];
      await setLevel(a.id, warehouse.id, 1);
      await setLevel(b.id, warehouse.id, 1);
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: a.sku, quantity: 50 }]);
      expect((await batch(syncId, 1, [{ sku: b.sku, quantity: 20 }])).statusCode).toBe(200);
      const summary = await completed(syncId, 1);
      expect(summary.counts).toMatchObject({ received: 1, recognised: 1 });
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 0 });
      expect(await level(b.id, warehouse.id)).toMatchObject({ on_hand: 20 });
    });

    it('stores a negative quantity as 0 and refuses a fraction (FR-013)', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      await setLevel(a.id, warehouse.id, 8);
      const syncId = await start({ warehouseCode: warehouse.code });
      const fraction = await batch(syncId, 1, [{ sku: a.sku, quantity: 1.5 }]);
      expect(fraction.statusCode).toBe(400);
      expect(errorOf(fraction).code).toBe(ERROR_CODES.VALIDATION_FAILED);
      await batch(syncId, 1, [{ sku: a.sku, quantity: -3 }]);
      await completed(syncId, 1);
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 0 });
    });

    it('reports an unknown SKU in the batch and the summary, and skips it (FR-012)', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      const syncId = await start({ warehouseCode: warehouse.code });
      const res = await batch(syncId, 1, [{ sku: a.sku, quantity: 2 }, { sku: 'NO-SUCH-SKU', quantity: 9 }]);
      expect((res.json() as { data: unknown }).data).toMatchObject({ received: 2, recognised: 1, unknownSkus: ['NO-SUCH-SKU'] });
      const summary = await completed(syncId, 1);
      expect(summary.counts).toMatchObject({ received: 2, recognised: 1, unknown: 1 });
      expect(summary.unknownSkus).toEqual(['NO-SUCH-SKU']);
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 2 });
    });

    it('answers a repeated completion the same and applies nothing again (FR-006)', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: a.sku, quantity: 6 }]);
      const first = await completed(syncId, 1);
      await sql(`update "stock_levels" set "on_hand" = 99 where "product_id" = ? and "warehouse_id" = ?`, [a.id, warehouse.id]);
      const again = await completed(syncId, 1);
      expect(again).toEqual(first);
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 99 });
      expect(await h.auditLogService.query({ action: 'stock_sync.complete', objectId: syncId })).toHaveLength(1);
    });

    it('records no audit entry for a completion that changed nothing (FR-021)', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      await setLevel(a.id, warehouse.id, 4);
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: a.sku, quantity: 4 }]);
      expect((await completed(syncId, 1)).counts).toMatchObject({ changed: 0, zeroed: 0 });
      expect(await h.auditLogService.query({ action: 'stock_sync.complete', objectId: syncId })).toHaveLength(0);
    });

    it('answers the session status while open, with what it has received', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      const syncId = await start({ warehouseCode: warehouse.code, sourceSystem: 'erp' });
      await batch(syncId, 2, [{ sku: a.sku, quantity: 1 }, { sku: 'UNKNOWN-1', quantity: 1 }]);
      const res = await call('GET', `${BASE}/${syncId}`);
      expect(res.statusCode).toBe(200);
      expect(stockSyncSummarySchema.parse((res.json() as { data: unknown }).data)).toMatchObject({
        status: 'open',
        sourceSystem: 'erp',
        completedAt: null,
        receivedBatches: [2],
        counts: { received: 2, recognised: 1, unknown: 1, changed: 0, zeroed: 0, releasedAllocations: 0 },
        unknownSkus: ['UNKNOWN-1'],
      });
    });
  });

  describe('a run that breaks off changes nothing (US2)', () => {
    it('refuses a completion with a missing batch, changes nothing, stays open, then completes', async () => {
      const warehouse = await createWarehouse();
      const [a, b] = (await createProducts(2)) as [{ sku: string; id: string }, { sku: string; id: string }];
      await setLevel(a.id, warehouse.id, 3);
      await setLevel(b.id, warehouse.id, 3);
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: a.sku, quantity: 10 }]);
      await batch(syncId, 3, [{ sku: 'UNKNOWN-3', quantity: 1 }]);

      const refused = await complete(syncId, 3);
      expect(refused.statusCode).toBe(409);
      expect(refused.headers['cache-control']).toBe('private, no-store');
      expect(errorOf(refused)).toMatchObject({
        code: ERROR_CODES.STOCK_SYNC_INCOMPLETE,
        details: { batchCount: 3, missingBatches: [2], unexpectedBatches: [] },
      });
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 3 });
      expect(await level(b.id, warehouse.id)).toMatchObject({ on_hand: 3 });

      const tooFew = await complete(syncId, 1);
      expect(errorOf(tooFew)).toMatchObject({
        code: ERROR_CODES.STOCK_SYNC_INCOMPLETE,
        details: { missingBatches: [], unexpectedBatches: [3] },
      });

      expect((await batch(syncId, 2, [{ sku: b.sku, quantity: 20 }])).statusCode).toBe(200);
      await completed(syncId, 3);
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 10 });
      expect(await level(b.id, warehouse.id)).toMatchObject({ on_hand: 20 });
    });

    it('expires a session not completed in time, persists the status, and refuses it ever after (FR-007)', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      await setLevel(a.id, warehouse.id, 3);
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: a.sku, quantity: 10 }]);
      await sql(`update "stock_syncs" set "expires_at" = now() - interval '1 minute' where "id" = ?`, [syncId]);

      const late = await batch(syncId, 2, [{ sku: 'X', quantity: 1 }]);
      expect(late.statusCode).toBe(409);
      expect(errorOf(late)).toMatchObject({ code: ERROR_CODES.STOCK_SYNC_NOT_OPEN, details: { status: 'expired' } });
      // The refusal did not roll the expiry back.
      expect(await sql(`select "status" from "stock_syncs" where "id" = ?`, [syncId])).toEqual([{ status: 'expired' }]);
      expect(await sql(`select 1 from "stock_sync_items" where "sync_id" = ?`, [syncId])).toHaveLength(0);

      const res = await complete(syncId, 1);
      expect(errorOf(res)).toMatchObject({ code: ERROR_CODES.STOCK_SYNC_NOT_OPEN, details: { status: 'expired' } });
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 3 });
      const status = await call('GET', `${BASE}/${syncId}`);
      expect((status.json() as { data: StockSyncSummary }).data).toMatchObject({
        status: 'expired',
        receivedBatches: [1],
        counts: { received: 1, recognised: 1 },
      });
    });

    it('expires a session on the status read that finds it past its deadline', async () => {
      const warehouse = await createWarehouse();
      const syncId = await start({ warehouseCode: warehouse.code });
      await sql(`update "stock_syncs" set "expires_at" = now() - interval '1 minute' where "id" = ?`, [syncId]);
      const status = await call('GET', `${BASE}/${syncId}`);
      expect((status.json() as { data: StockSyncSummary }).data.status).toBe('expired');
      expect(await sql(`select "status" from "stock_syncs" where "id" = ?`, [syncId])).toEqual([{ status: 'expired' }]);
    });

    it('supersedes an open session of the same warehouse; the old one is refused (FR-008)', async () => {
      const warehouse = await createWarehouse();
      const elsewhere = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      await setLevel(a.id, warehouse.id, 3);
      const old = await start({ warehouseCode: warehouse.code });
      const unrelated = await start({ warehouseCode: elsewhere.code });
      await batch(old, 1, [{ sku: a.sku, quantity: 10 }]);
      const fresh = await start({ warehouseCode: warehouse.code });

      for (const res of [await batch(old, 2, [{ sku: a.sku, quantity: 1 }]), await complete(old, 1)]) {
        expect(res.statusCode).toBe(409);
        expect(errorOf(res)).toMatchObject({ code: ERROR_CODES.STOCK_SYNC_NOT_OPEN, details: { status: 'superseded' } });
      }
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 3 });
      expect(await sql(`select 1 from "stock_sync_items" where "sync_id" = ?`, [old])).toHaveLength(0);
      // Another warehouse's session is not superseded.
      expect(await sql(`select "status" from "stock_syncs" where "id" = ?`, [unrelated])).toEqual([{ status: 'open' }]);

      await batch(fresh, 1, [{ sku: a.sku, quantity: 4 }]);
      await completed(fresh, 1);
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 4 });
    });

    it('deletes finished sessions older than 30 days when a session starts (FR-025)', async () => {
      const warehouse = await createWarehouse();
      const old = await start({ warehouseCode: warehouse.code });
      const recent = await start({ warehouseCode: warehouse.code });
      await sql(
        `update "stock_syncs" set "status" = 'expired', "finished_at" = now() - interval '31 days' where "id" = ?`,
        [old],
      );
      await sql(
        `update "stock_syncs" set "status" = 'expired', "finished_at" = now() - interval '29 days' where "id" = ?`,
        [recent],
      );
      await start({ warehouseCode: warehouse.code });
      expect(await sql(`select "id" from "stock_syncs" where "id" in (?, ?)`, [old, recent])).toEqual([{ id: recent }]);
    });

    it('refuses a completion that recognised no product, and stays open (FR-009)', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      await setLevel(a.id, warehouse.id, 3);
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: 'WRONG-KEY-1', quantity: 5 }]);
      const res = await complete(syncId, 1);
      expect(res.statusCode).toBe(422);
      expect(errorOf(res).code).toBe(ERROR_CODES.STOCK_SYNC_EMPTY);
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 3 });
      expect(await sql(`select "status" from "stock_syncs" where "id" = ?`, [syncId])).toEqual([{ status: 'open' }]);
    });

    it('refuses a SKU twice in a batch or in two batches, naming it (FR-010)', async () => {
      const warehouse = await createWarehouse();
      const [a, b] = (await createProducts(2)) as [{ sku: string; id: string }, { sku: string; id: string }];
      const syncId = await start({ warehouseCode: warehouse.code });
      const twice = await batch(syncId, 1, [{ sku: a.sku, quantity: 1 }, { sku: a.sku, quantity: 2 }]);
      expect(twice.statusCode).toBe(422);
      expect(errorOf(twice)).toMatchObject({ code: ERROR_CODES.STOCK_SYNC_DUPLICATE_SKU, details: { skus: [a.sku] } });

      await batch(syncId, 1, [{ sku: a.sku, quantity: 1 }]);
      const across = await batch(syncId, 2, [{ sku: b.sku, quantity: 1 }, { sku: a.sku, quantity: 3 }]);
      expect(across.statusCode).toBe(422);
      expect(errorOf(across)).toMatchObject({ code: ERROR_CODES.STOCK_SYNC_DUPLICATE_SKU, details: { skus: [a.sku] } });
      // The refused batch staged nothing.
      const status = await call('GET', `${BASE}/${syncId}`);
      expect((status.json() as { data: StockSyncSummary }).data).toMatchObject({ receivedBatches: [1], counts: { received: 1 } });
    });

    it('refuses a snapshot in the future or not after the last completed one', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      const future = await call('POST', BASE, {
        warehouseCode: warehouse.code,
        snapshotAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
      expect(future.statusCode).toBe(422);
      expect(errorOf(future).code).toBe(ERROR_CODES.STOCK_SYNC_SNAPSHOT_INVALID);

      const snapshotAt = nextSnapshot();
      const first = await call('POST', BASE, { warehouseCode: warehouse.code, snapshotAt });
      const syncId = (first.json() as { data: { syncId: string } }).data.syncId;
      await batch(syncId, 1, [{ sku: a.sku, quantity: 1 }]);
      await completed(syncId, 1);
      const stale = await call('POST', BASE, { warehouseCode: warehouse.code, snapshotAt });
      expect(stale.statusCode).toBe(422);
      expect(errorOf(stale).code).toBe(ERROR_CODES.STOCK_SYNC_SNAPSHOT_INVALID);
    });

    it('answers 404 for an unknown warehouse or session and 400 for a malformed request', async () => {
      const unknownWarehouse = await call('POST', BASE, { snapshotAt: nextSnapshot(), warehouseCode: 'no-such-warehouse' });
      expect(unknownWarehouse.statusCode).toBe(404);
      expect(errorOf(unknownWarehouse).code).toBe(ERROR_CODES.WAREHOUSE_NOT_FOUND);

      for (const res of [
        await call('GET', `${BASE}/${randomUUID()}`),
        await batch(randomUUID(), 1, [{ sku: 'A', quantity: 1 }]),
        await complete('not-a-uuid', 1),
      ]) {
        expect(res.statusCode).toBe(404);
        expect(errorOf(res).code).toBe(ERROR_CODES.STOCK_SYNC_NOT_FOUND);
      }

      const warehouse = await createWarehouse();
      const syncId = await start({ warehouseCode: warehouse.code });
      for (const res of [
        await call('POST', BASE, {}),
        await call('PUT', `${BASE}/${syncId}/batches/0`, { items: [{ sku: 'A', quantity: 1 }] }),
        await call('PUT', `${BASE}/${syncId}/batches/1001`, { items: [{ sku: 'A', quantity: 1 }] }),
        await batch(syncId, 1, []),
        await batch(syncId, 1, Array.from({ length: 1001 }, (_, i) => ({ sku: `S-${i}`, quantity: 1 }))),
        await complete(syncId, 0),
      ]) {
        expect(res.statusCode, res.body).toBe(400);
        expect(errorOf(res).code).toBe(ERROR_CODES.VALIDATION_FAILED);
      }
    });
  });

  describe('orders the ERP does and does not know yet (US3)', () => {
    const ERP = `erp_${randomUUID().slice(0, 6)}`;

    beforeAll(async () => {
      await sql(`update "stock_levels" set "on_hand" = 100000 where "product_id" = ?`, [SEED_PRODUCT_101_ID]);
    });

    async function place(quantity: number): Promise<{ orderId: string; itemId: string }> {
      const add = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', payload: { productId: SEED_PRODUCT_101_ID, quantity }, ...BUYER });
      expect(add.statusCode, add.body).toBe(200);
      const placed = await h.app.inject({
        method: 'POST',
        url: '/api/v1/orders',
        payload: {
          deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
          billingAddressId: SEED_ADDRESS_BILLING_ID,
          deliveryMethodId: SEED_DELIVERY_METHOD_ID,
          paymentMethodId: SEED_PAYMENT_METHOD_ID,
        },
        ...BUYER,
      });
      expect(placed.statusCode, placed.body).toBe(201);
      const orderId = (placed.json() as { data: { id: string } }).data.id;
      const [item] = await sql<{ id: string }>(`select "id" from "order_items" where "order_id" = ?`, [orderId]);
      return { orderId, itemId: item!.id };
    }

    async function reference(orderId: string, state: 'pending' | 'synced', at: Date): Promise<void> {
      await sql(
        `insert into "order_external_references" ("id", "organization_id", "order_id", "system", "state", "created_at", "updated_at")
         select gen_random_uuid(), "organization_id", "id", ?, ?, ?, ? from "orders" where "id" = ?`,
        [ERP, state, at, at, orderId],
      );
    }

    const allocation = async (itemId: string) =>
      (await sql<{ released_at: Date | null; warehouse_id: string }>(
        `select "released_at", "warehouse_id" from "stock_allocations" where "order_item_id" = ?`,
        [itemId],
      ))[0];

    it('keeps a pending order deducted, releases an order the ERP held by the snapshot once, and keeps a later one', async () => {
      const pending = await place(2);
      const known = await place(3);
      const later = await place(4);
      expect((await allocation(known.itemId))!.warehouse_id).toBe(DEFAULT_WAREHOUSE_ID);

      const snapshotAt = new Date(nextSnapshot());
      await reference(pending.orderId, 'pending', new Date(snapshotAt.getTime() - 60_000));
      await reference(known.orderId, 'synced', new Date(snapshotAt.getTime() - 60_000));
      await reference(later.orderId, 'synced', new Date(snapshotAt.getTime() + 60_000));
      const reservedBefore = (await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID))!.reserved;

      const res = await call('POST', BASE, { snapshotAt: snapshotAt.toISOString(), sourceSystem: ERP });
      expect(res.statusCode, res.body).toBe(201);
      const syncId = (res.json() as { data: { syncId: string } }).data.syncId;
      const sku = (await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [SEED_PRODUCT_101_ID]))[0]!.sku;
      await batch(syncId, 1, [{ sku, quantity: 500 }]);
      const summary = await completed(syncId, 1);

      expect(summary.counts.releasedAllocations).toBe(1);
      expect(await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID)).toEqual({ on_hand: 500, reserved: reservedBefore - 3 });
      expect((await allocation(known.itemId))!.released_at).not.toBeNull();
      expect((await allocation(pending.itemId))!.released_at).toBeNull();
      expect((await allocation(later.itemId))!.released_at).toBeNull();

      // FR-018 — cancelling the released order gives nothing back.
      const cancel = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/orders/${known.orderId}/status`,
        payload: { to: 'cancelled' },
        cookies: ADMIN,
      });
      expect(cancel.statusCode, cancel.body).toBe(200);
      expect(await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID)).toEqual({ on_hand: 500, reserved: reservedBefore - 3 });

      // A second synchronisation releases nothing a second time.
      const next = await start({ sourceSystem: ERP });
      await batch(next, 1, [{ sku, quantity: 500 }]);
      expect((await completed(next, 1)).counts.releasedAllocations).toBe(0);
      expect(await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID)).toEqual({ on_hand: 500, reserved: reservedBefore - 3 });
    });

    it('releases nothing without a source system (FR-019)', async () => {
      const known = await place(1);
      const snapshotAt = new Date(nextSnapshot());
      await reference(known.orderId, 'synced', new Date(snapshotAt.getTime() - 60_000));
      const res = await call('POST', BASE, { snapshotAt: snapshotAt.toISOString() });
      const syncId = (res.json() as { data: { syncId: string } }).data.syncId;
      const sku = (await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [SEED_PRODUCT_101_ID]))[0]!.sku;
      await batch(syncId, 1, [{ sku, quantity: 500 }]);
      expect((await completed(syncId, 1)).counts.releasedAllocations).toBe(0);
      expect((await allocation(known.itemId))!.released_at).toBeNull();
    });

    // Issue #3841 — a sent order's pieces left the stock when it was sent; the run neither releases
    // that allocation nor takes its `reserved` off again, and records that it synchronises the warehouse.
    it('skips an allocation a sent order consumed, and registers its source system for the warehouse', async () => {
      const system = `erp_${randomUUID().slice(0, 6)}`;
      const sent = await place(3);
      const snapshotAt = new Date(nextSnapshot());
      await sql(
        `insert into "order_external_references" ("id", "organization_id", "order_id", "system", "state", "created_at", "updated_at")
         select gen_random_uuid(), "organization_id", "id", ?, 'synced', ?, ? from "orders" where "id" = ?`,
        [system, new Date(snapshotAt.getTime() - 60_000), new Date(snapshotAt.getTime() - 60_000), sent.orderId],
      );
      expect(await sql(`select 1 from "stock_sync_sources" where "source_system" = ?`, [system])).toEqual([]);
      for (const to of ['on_hold', 'shipment_sent']) {
        const moved = await h.app.inject({
          method: 'POST',
          url: `/api/v1/admin/orders/${sent.orderId}/status`,
          payload: { to },
          cookies: ADMIN,
        });
        expect(moved.statusCode, moved.body).toBe(200);
      }
      // No run of this system has covered the warehouse yet, so the order was taken off when sent.
      const consumed = await sql<{ consumed_at: Date | null; released_at: Date | null }>(
        `select "consumed_at", "released_at" from "stock_allocations" where "order_item_id" = ?`,
        [sent.itemId],
      );
      expect(consumed[0]!.consumed_at).not.toBeNull();
      const reservedBefore = (await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID))!.reserved;

      const res = await call('POST', BASE, { snapshotAt: snapshotAt.toISOString(), sourceSystem: system });
      expect(res.statusCode, res.body).toBe(201);
      const syncId = (res.json() as { data: { syncId: string } }).data.syncId;
      const sku = (await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [SEED_PRODUCT_101_ID]))[0]!.sku;
      await batch(syncId, 1, [{ sku, quantity: 500 }]);
      const summary = await completed(syncId, 1);

      expect(summary.counts.releasedAllocations).toBe(0);
      expect((await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID))!.reserved).toBe(reservedBefore);
      expect(
        await sql<{ warehouse_id: string }>(`select "warehouse_id" from "stock_sync_sources" where "source_system" = ?`, [system]),
      ).toEqual([{ warehouse_id: DEFAULT_WAREHOUSE_ID }]);
    });

    // Issue #3841 — an order the ERP confirmed, in a warehouse that ERP synchronises: sending it and
    // then cancelling it neither consume nor release its allocation, since the ERP's figure already
    // lacks the pieces. It stays held until that system's next completed run, which releases it.
    it('releases at the next run what a cancel of an ERP-confirmed sent order left held', async () => {
      const system = `erp_${randomUUID().slice(0, 6)}`;
      const sku = (await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [SEED_PRODUCT_101_ID]))[0]!.sku;
      // A first run of the system over the warehouse: from now on it answers for its stock.
      const first = await start({ sourceSystem: system });
      await batch(first, 1, [{ sku, quantity: 500 }]);
      await completed(first, 1);

      const order = await place(3);
      const confirmedAt = new Date(clock + 500);
      await sql(
        `insert into "order_external_references" ("id", "organization_id", "order_id", "system", "state", "created_at", "updated_at")
         select gen_random_uuid(), "organization_id", "id", ?, 'synced', ?, ? from "orders" where "id" = ?`,
        [system, confirmedAt, confirmedAt, order.orderId],
      );
      const held = await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID);
      for (const to of ['on_hold', 'shipment_sent', 'cancelled']) {
        const moved = await h.app.inject({
          method: 'POST',
          url: `/api/v1/admin/orders/${order.orderId}/status`,
          payload: { to },
          cookies: ADMIN,
        });
        expect(moved.statusCode, moved.body).toBe(200);
      }
      const kept = await sql<{ consumed_at: Date | null; released_at: Date | null }>(
        `select "consumed_at", "released_at" from "stock_allocations" where "order_item_id" = ?`,
        [order.itemId],
      );
      expect(kept).toEqual([{ consumed_at: null, released_at: null }]);
      expect(await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID)).toEqual(held);

      const next = await start({ sourceSystem: system });
      await batch(next, 1, [{ sku, quantity: 497 }]);
      const summary = await completed(next, 1);

      expect(summary.counts.releasedAllocations).toBe(1);
      expect(await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID)).toEqual({ on_hand: 497, reserved: held!.reserved - 3 });
      const after = await sql<{ consumed_at: Date | null; released_at: Date | null }>(
        `select "consumed_at", "released_at" from "stock_allocations" where "order_item_id" = ?`,
        [order.itemId],
      );
      expect(after[0]!.released_at).not.toBeNull();
      expect(after[0]!.consumed_at).toBeNull();
    });

    it('serialises with a placement running at the same time: both land, neither overwrites the other', async () => {
      const sku = (await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [SEED_PRODUCT_101_ID]))[0]!.sku;
      const reservedBefore = (await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID))!.reserved;
      const add = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', payload: { productId: SEED_PRODUCT_101_ID, quantity: 5 }, ...BUYER });
      expect(add.statusCode).toBe(200);
      const syncId = await start({});
      await batch(syncId, 1, [{ sku, quantity: 700 }]);

      const [placed, done] = await Promise.all([
        h.app.inject({
          method: 'POST',
          url: '/api/v1/orders',
          payload: {
            deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
            billingAddressId: SEED_ADDRESS_BILLING_ID,
            deliveryMethodId: SEED_DELIVERY_METHOD_ID,
            paymentMethodId: SEED_PAYMENT_METHOD_ID,
          },
          ...BUYER,
        }),
        complete(syncId, 1),
      ]);
      expect(placed.statusCode, placed.body).toBe(201);
      expect(done.statusCode, done.body).toBe(200);
      expect(await level(SEED_PRODUCT_101_ID, DEFAULT_WAREHOUSE_ID)).toEqual({ on_hand: 700, reserved: reservedBefore + 5 });
    });
  });

  describe('access (FR-020, FR-024)', () => {
    it('refuses a request with no key and a key without the scope', async () => {
      const anonymous = await call('POST', BASE, { snapshotAt: nextSnapshot() }, null);
      expect(anonymous.statusCode).toBe(401);
      expect(anonymous.headers['cache-control']).toBe('private, no-store');

      const catalogOnly = await mint(['catalog:read']);
      const wrongScope = await call('POST', BASE, { snapshotAt: nextSnapshot() }, catalogOnly);
      expect(wrongScope.statusCode).toBe(403);
      expect(errorOf(wrongScope).code).toBe(ERROR_CODES.API_KEY_OUT_OF_SCOPE);
    });

    it('answers 503 MODULE_DISABLED while inventory or api_keys is off', async () => {
      for (const moduleId of ['inventory', 'api_keys']) {
        await withModuleOff(moduleId, 'deactivated', async () => {
          const res = await call('POST', BASE, { snapshotAt: nextSnapshot() });
          expect(res.statusCode, `${moduleId}: ${res.body}`).toBe(503);
          expect(errorOf(res).code).toBe(ERROR_CODES.MODULE_DISABLED);
        });
      }
    });
  });

  describe('the operator sees the last synchronisation (US4)', () => {
    it('answers the last completed synchronisation on the admin API', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: a.sku, quantity: 2 }, { sku: 'ADMIN-UNKNOWN', quantity: 1 }]);
      const summary = await completed(syncId, 1);
      // A later run that is still open is not the last completed one.
      await start({ warehouseCode: warehouse.code });

      const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/inventory/stock-syncs/latest', cookies: ADMIN });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { data: StockSyncSummary }).data).toEqual(summary);
    });
  });

  describe('low stock after a run (issue #2897)', () => {
    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** The recorded sends of `kind`. */
    const recorded = async (kind: string): Promise<Array<{ message_id: string; subject: string; status: string }>> =>
      sql(`select "message_id", "subject", "status" from "email_deliveries" where "kind" = ?`, [kind]);

    it('reports every product the run took to its threshold in one digest, and sends no single alert', async () => {
      vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', 'stock@example.test');
      const warehouse = await createWarehouse();
      const products = await createProducts(4);
      const [a, b, , plenty] = products as [ProductRef, ProductRef, ProductRef, ProductRef];
      for (const p of products) await setLevel(p.id, warehouse.id, 9);
      await sql(
        `update "products" set "manage_stock" = true, "low_stock_threshold" = 5 where "id" in (?, ?, ?, ?)`,
        products.map((p) => p.id),
      );
      // Issue #4013 — the threshold of one of them is the warehouse's default; its own does not count.
      await sql(`update "products" set "low_stock_threshold_mode" = 'per_warehouse', "low_stock_threshold" = 0 where "id" = ?`, [b.id]);
      await sql(`update "warehouses" set "default_low_stock_threshold" = 2 where "id" = ?`, [warehouse.id]);
      const alertsBefore = (await recorded('low_stock_alert')).length;
      // Another file of the same worker may have left digests of its own.
      const digestsBefore = new Set((await recorded('low_stock_digest')).map((row) => row.message_id));
      const newDigests = async () => (await recorded('low_stock_digest')).filter((row) => !digestsBefore.has(row.message_id));

      // The event of every changed level names the run.
      const runs = new Map<string, unknown>();
      const off = h.eventBus.on('inventory.adjusted.v1' as never, ((payload: { productId: string; syncId?: string }) => {
        runs.set(payload.productId, payload.syncId);
      }) as never);

      const syncId = await start({ warehouseCode: warehouse.code });
      const res = await batch(syncId, 1, [
        { sku: a.sku, quantity: 5 },
        { sku: b.sku, quantity: 1 },
        { sku: plenty.sku, quantity: 6 },
      ]);
      expect(res.statusCode, res.body).toBe(200);
      await completed(syncId, 1);

      // The digest and the events follow the answer.
      await vi.waitFor(
        async () => {
          expect(await newDigests()).toHaveLength(1);
          expect([...runs.keys()].sort()).toEqual(products.map((p) => p.id).sort());
        },
        { timeout: 10_000 },
      );
      off();
      const [digest] = await newDigests();
      expect(digest!.message_id).toBe(`inventory.low-stock-digest:${syncId}`);
      // `a`, `b` and the one the ERP left out; `plenty` stays above its threshold.
      expect(digest!.subject).toMatch(/: 3$/);
      expect(new Set(runs.values())).toEqual(new Set([syncId]));
      expect(await recorded('low_stock_alert')).toHaveLength(alertsBefore);
    });
  });

  describe('the order of snapshots holds under concurrency (FR-008)', () => {
    /** An open transaction on its own connection holding `sql` until `release()`. */
    async function gate(statement: string, params: unknown[]): Promise<{ release: () => Promise<void> }> {
      let taken!: () => void;
      const lockTaken = new Promise<void>((resolve) => (taken = resolve));
      let free!: () => void;
      const freed = new Promise<void>((resolve) => (free = resolve));
      const holder = h
        .em()
        .fork()
        .transactional(async (tem) => {
          await tem.execute(statement, params);
          taken();
          await freed;
        });
      holder.catch(() => undefined);
      await lockTaken;
      return {
        release: async () => {
          free();
          await holder;
        },
      };
    }

    const lockWaiters = async (): Promise<number> =>
      Number(
        (
          await sql<{ n: number }>(
            `select count(*)::int as "n" from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
          )
        )[0]!.n,
      );

    /** Polls `pg_stat_activity` until `n` backends wait on a lock — an observed state, never a sleep. */
    async function untilWaiting(n: number, what: string): Promise<void> {
      const deadline = Date.now() + 10_000;
      while ((await lockWaiters()) < n) {
        if (Date.now() > deadline) throw new Error(`never reached: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }

    it('refuses a start that waited on a completion with a newer snapshot', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      await setLevel(a.id, warehouse.id, 3);
      const older = nextSnapshot();
      const newer = nextSnapshot();
      const running = await call('POST', BASE, { snapshotAt: newer, warehouseCode: warehouse.code });
      const syncId = (running.json() as { data: { syncId: string } }).data.syncId;
      await batch(syncId, 1, [{ sku: a.sku, quantity: 9 }]);

      // The completion locks its session, then waits here on the stock row.
      const held = await gate(
        `select 1 from "stock_levels" where "warehouse_id" = ? and "product_id" = ? for update`,
        [warehouse.id, a.id],
      );
      const completing = complete(syncId, 1);
      await untilWaiting(1, 'the completion waits on the stock row');
      // The start passes the snapshot check against what has completed so far
      // (nothing) and waits on the open session the completion holds.
      const starting = call('POST', BASE, { snapshotAt: older, warehouseCode: warehouse.code });
      await untilWaiting(2, 'the start waits on the session');
      await held.release();

      expect((await completing).statusCode).toBe(200);
      const started = await starting;
      expect(started.statusCode, started.body).toBe(422);
      expect(errorOf(started)).toMatchObject({
        code: ERROR_CODES.STOCK_SYNC_SNAPSHOT_INVALID,
        details: { lastSnapshotAt: new Date(newer).toISOString() },
      });
      expect(await sql(`select 1 from "stock_syncs" where "warehouse_id" = ? and "status" = 'open'`, [warehouse.id])).toHaveLength(0);
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 9 });
    });

    it('refuses to complete a session whose snapshot a completed run has overtaken', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      await setLevel(a.id, warehouse.id, 3);
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: a.sku, quantity: 9 }]);
      // A state no start lets through any more, written directly: a completed
      // run of the same warehouse read later than this session.
      await sql(
        `insert into "stock_syncs" ("id", "warehouse_id", "status", "snapshot_at", "started_at", "expires_at", "finished_at", "completed_at")
         values (gen_random_uuid(), ?, 'completed', ?, now(), now(), now(), now())`,
        [warehouse.id, new Date(nextSnapshot())],
      );
      const res = await complete(syncId, 1);
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res)).toMatchObject({ code: ERROR_CODES.STOCK_SYNC_NOT_OPEN, details: { status: 'superseded' } });
      expect(await sql(`select "status" from "stock_syncs" where "id" = ?`, [syncId])).toEqual([{ status: 'superseded' }]);
      expect(await level(a.id, warehouse.id)).toMatchObject({ on_hand: 3 });
    });

    it('keeps the newest completed run of a warehouse past retention (FR-025)', async () => {
      const warehouse = await createWarehouse();
      const [a] = (await createProducts(1)) as [{ sku: string; id: string }];
      const syncId = await start({ warehouseCode: warehouse.code });
      await batch(syncId, 1, [{ sku: a.sku, quantity: 2 }]);
      await completed(syncId, 1);
      const longAgo = new Date(Date.now() - 40 * 86_400_000);
      await sql(
        `update "stock_syncs" set "snapshot_at" = ?, "started_at" = ?, "completed_at" = ?, "finished_at" = ? where "id" = ?`,
        [longAgo, longAgo, longAgo, longAgo, syncId],
      );
      // Only this run is completed anywhere, so the admin "latest" is answerable.
      await sql(`delete from "stock_syncs" where "id" <> ?`, [syncId]);

      // A start sweeps retention: the run stays, being the newest completed one.
      const fresh = await start({ warehouseCode: warehouse.code });
      expect(await sql(`select "id" from "stock_syncs" where "id" = ?`, [syncId])).toHaveLength(1);
      const latest = await h.app.inject({ method: 'GET', url: '/api/v1/admin/inventory/stock-syncs/latest', cookies: ADMIN });
      expect((latest.json() as { data: StockSyncSummary }).data.syncId).toBe(syncId);

      // And it still anchors the order of snapshots.
      await sql(`update "stock_syncs" set "status" = 'superseded', "finished_at" = now() where "id" = ?`, [fresh]);
      const stale = await call('POST', BASE, {
        warehouseCode: warehouse.code,
        snapshotAt: new Date(longAgo.getTime() - 60_000).toISOString(),
      });
      expect(stale.statusCode).toBe(422);
      expect(errorOf(stale).code).toBe(ERROR_CODES.STOCK_SYNC_SNAPSHOT_INVALID);
    });
  });
});
