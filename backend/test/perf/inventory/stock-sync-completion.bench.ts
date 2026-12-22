// perf-weight: fast — not yet measured on the CI runner; completion 1.0–2.6 s for 5000 products in 10 batches on a dev box (two runs), 25 s for the whole file (2026-12-22).
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/219-erp-stock-sync/` SC-001 — a full stock synchronisation of 5000
 * products sent in 10 batches completes within 5 s of the completion call.
 *
 * The products and half of their stock rows are inserted with SQL, and 500
 * products of the warehouse are left out so the completion zeroes them as well:
 * the bench measures the completion — the set-based write, the per-level
 * `inventory.adjusted.v1` emission and the summary — not product creation. The
 * batches go through HTTP, as an ERP sends them, and are not timed.
 *
 * Tuning knobs (env):
 *   PERF_STOCK_SYNC_PRODUCTS  — products named by the synchronisation (default 5000)
 *   PERF_STOCK_SYNC_BATCHES   — batches they are sent in (default 10)
 *   PERF_STOCK_SYNC_BUDGET_MS — the budget (default 5000)
 *   PERF_RUN                  — set to 'true' to run at all
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const productCount = Number(process.env['PERF_STOCK_SYNC_PRODUCTS'] ?? '5000');
const batchCount = Number(process.env['PERF_STOCK_SYNC_BATCHES'] ?? '10');
const budgetMs = Number(process.env['PERF_STOCK_SYNC_BUDGET_MS'] ?? '5000');
const omittedCount = 500;

describe.skipIf(!shouldRun)('inventory stock synchronisation — completion at the budgeted size (219 SC-001)', () => {
  let h: BackendServerHandle;
  let token: string;
  const tag = randomUUID().slice(0, 8);
  const warehouseCode = `sscb-${tag}`;
  let warehouseId: string;
  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    h.em().getConnection().execute(text, params) as Promise<T[]>;

  beforeAll(async () => {
    h = await setupBackendServer();
    const key = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      payload: { name: 'stock sync bench', scopes: ['inventory:write'] },
      cookies: { b2b_session: 'stub-admin-session' },
    });
    token = (key.json() as { data: { bearerToken: string } }).data.bearerToken;
    const warehouse = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/warehouses',
      payload: { name: 'Stock sync bench', code: warehouseCode },
      cookies: { b2b_session: 'stub-admin-session' },
    });
    warehouseId = (warehouse.json() as { data: { id: string } }).data.id;
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
       select gen_random_uuid(), 'SSCB-' || ? || '-' || lpad(g::text, 6, '0'), 'sscb-' || ? || '-' || g,
              'simple', 'active', 'Bench product', null, now(), now()
       from generate_series(1, ?) g`,
      [tag, tag, productCount + omittedCount],
    );
    // Every other named product already has a level (an update), the rest get one
    // (an insert), and the omitted ones have stock the completion takes to 0.
    await sql(
      `insert into stock_levels (id, product_id, variant_id, warehouse_id, on_hand, reserved, created_at, updated_at)
       select gen_random_uuid(), p.id, null, ?, 7, 0, now(), now()
         from (select id, row_number() over (order by sku) as n from products where sku like ?) p
        where p.n % 2 = 0 or p.n > ?`,
      [warehouseId, `SSCB-${tag}-%`, productCount],
    );
  }, 300_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it(`completes ${productCount} products in ${batchCount} batches within ${budgetMs} ms`, async () => {
    const headers = { authorization: `Bearer ${token}` };
    const started = await h.app.inject({
      method: 'POST',
      url: '/api/v1/external/inventory/stock-syncs',
      headers,
      payload: { snapshotAt: new Date().toISOString(), warehouseCode },
    });
    expect(started.statusCode, started.body).toBe(201);
    const syncId = (started.json() as { data: { syncId: string } }).data.syncId;

    const per = Math.ceil(productCount / batchCount);
    for (let b = 0; b < batchCount; b += 1) {
      const items = Array.from({ length: Math.min(per, productCount - b * per) }, (_, i) => ({
        sku: `SSCB-${tag}-${String(b * per + i + 1).padStart(6, '0')}`,
        quantity: (b * per + i) % 50,
      }));
      const res = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/external/inventory/stock-syncs/${syncId}/batches/${b + 1}`,
        headers,
        payload: { items },
      });
      expect(res.statusCode, res.body).toBe(200);
    }

    const t0 = performance.now();
    const done = await h.app.inject({
      method: 'POST',
      url: `/api/v1/external/inventory/stock-syncs/${syncId}/complete`,
      headers,
      payload: { batchCount },
    });
    const elapsed = performance.now() - t0;
    expect(done.statusCode, done.body).toBe(200);
    const counts = (done.json() as { data: { counts: Record<string, number> } }).data.counts;
    // eslint-disable-next-line no-console
    console.log(`[perf] stock sync completion: ${productCount} products, ${batchCount} batches, ${elapsed.toFixed(0)} ms`, counts);
    expect(counts['recognised']).toBe(productCount);
    expect(counts['zeroed']).toBe(omittedCount);
    const [after] = await sql<{ total: string }>(
      `select sum(on_hand)::text as total from stock_levels where warehouse_id = ?`,
      [warehouseId],
    );
    expect(Number(after!.total)).toBe(
      Array.from({ length: productCount }, (_, i) => i % 50).reduce((a, q) => a + q, 0),
    );
    expect(elapsed).toBeLessThan(budgetMs);
  }, 300_000);
});
