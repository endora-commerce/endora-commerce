// perf-weight: heavy — not yet measured on the CI runner; on a dev box the 5000-product completion takes 1.0–2.6 s and the 20 000-product run, events included, about a minute (2026-12-23).
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/219-erp-stock-sync/` — a full stock synchronisation at size.
 *
 * 1. SC-001: 5000 products sent in 10 batches complete within 5 s of the
 *    completion call. Half of them already have a level (an update), the rest
 *    get one (an insert), and 500 products of the warehouse are left out, so the
 *    completion zeroes them as well.
 * 2. Volume: 20 000 products whose every level changes. Beside the completion
 *    time it measures what follows the answer — one `inventory.adjusted.v1` per
 *    changed level, dispatched after the commit with a bounded number in flight
 *    — as the total dispatch time and the peak number of dispatches a listener
 *    of this file sees at once.
 *
 * Products and levels are inserted with SQL; the batches go through HTTP, as an
 * ERP sends them, and are not timed.
 *
 * Tuning knobs (env):
 *   PERF_STOCK_SYNC_PRODUCTS        — products of scenario 1 (default 5000)
 *   PERF_STOCK_SYNC_BATCHES         — batches of scenario 1 (default 10)
 *   PERF_STOCK_SYNC_BUDGET_MS       — the budget of scenario 1 (default 5000)
 *   PERF_STOCK_SYNC_VOLUME_PRODUCTS — products of scenario 2 (default 20000)
 *   PERF_RUN                        — set to 'true' to run at all
 */

const shouldRun = process.env['PERF_RUN'] === 'true';
const productCount = Number(process.env['PERF_STOCK_SYNC_PRODUCTS'] ?? '5000');
const batchCount = Number(process.env['PERF_STOCK_SYNC_BATCHES'] ?? '10');
const budgetMs = Number(process.env['PERF_STOCK_SYNC_BUDGET_MS'] ?? '5000');
const volumeCount = Number(process.env['PERF_STOCK_SYNC_VOLUME_PRODUCTS'] ?? '20000');
const omittedCount = 500;
const ADMIN = { b2b_session: 'stub-admin-session' };

describe.skipIf(!shouldRun)('inventory stock synchronisation at size (219 SC-001)', () => {
  let h: BackendServerHandle;
  let token: string;
  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    h.em().getConnection().execute(text, params) as Promise<T[]>;

  /** A warehouse, `named + omitted` products, and levels per `levelled(n)` (1-based, by SKU). */
  async function prepare(named: number, omitted: number, levelled: string): Promise<{ tag: string; code: string; id: string }> {
    const tag = randomUUID().slice(0, 8);
    const code = `sscb-${tag}`;
    const warehouse = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/warehouses',
      payload: { name: `Stock sync bench ${tag}`, code },
      cookies: ADMIN,
    });
    const id = (warehouse.json() as { data: { id: string } }).data.id;
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
       select gen_random_uuid(), 'SSCB-' || ? || '-' || lpad(g::text, 6, '0'), 'sscb-' || ? || '-' || g,
              'simple', 'active', 'Bench product', null, now(), now()
       from generate_series(1, ?) g`,
      [tag, tag, named + omitted],
    );
    await sql(
      `insert into stock_levels (id, product_id, variant_id, warehouse_id, on_hand, reserved, created_at, updated_at)
       select gen_random_uuid(), p.id, null, ?, 7, 0, now(), now()
         from (select id, row_number() over (order by sku) as n from products where sku like ?) p
        where ${levelled}`,
      [id, `SSCB-${tag}-%`, named],
    );
    return { tag, code, id };
  }

  /** Starts, sends `named` items in `batches` batches, and times the completion call. */
  async function synchronise(
    target: { tag: string; code: string },
    named: number,
    batches: number,
    quantity: (n: number) => number,
  ): Promise<{ elapsed: number; counts: Record<string, number> }> {
    const headers = { authorization: `Bearer ${token}` };
    const started = await h.app.inject({
      method: 'POST',
      url: '/api/v1/external/inventory/stock-syncs',
      headers,
      payload: { snapshotAt: new Date().toISOString(), warehouseCode: target.code },
    });
    expect(started.statusCode, started.body).toBe(201);
    const syncId = (started.json() as { data: { syncId: string } }).data.syncId;
    const per = Math.ceil(named / batches);
    for (let b = 0; b < batches; b += 1) {
      const items = Array.from({ length: Math.min(per, named - b * per) }, (_, i) => ({
        sku: `SSCB-${target.tag}-${String(b * per + i + 1).padStart(6, '0')}`,
        quantity: quantity(b * per + i),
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
      payload: { batchCount: batches },
    });
    const elapsed = performance.now() - t0;
    expect(done.statusCode, done.body).toBe(200);
    return { elapsed, counts: (done.json() as { data: { counts: Record<string, number> } }).data.counts };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const key = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      payload: { name: 'stock sync bench', scopes: ['inventory:write'] },
      cookies: ADMIN,
    });
    token = (key.json() as { data: { bearerToken: string } }).data.bearerToken;
  }, 300_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it(`completes ${productCount} products in ${batchCount} batches within ${budgetMs} ms`, async () => {
    const target = await prepare(productCount, omittedCount, 'p.n % 2 = 0 or p.n > ?');
    const { elapsed, counts } = await synchronise(target, productCount, batchCount, (n) => n % 50);
    // eslint-disable-next-line no-console
    console.log(`[perf] stock sync completion: ${productCount} products, ${batchCount} batches, ${elapsed.toFixed(0)} ms`, counts);
    expect(counts['recognised']).toBe(productCount);
    expect(counts['zeroed']).toBe(omittedCount);
    const [after] = await sql<{ total: string }>(
      `select sum(on_hand)::text as total from stock_levels where warehouse_id = ?`,
      [target.id],
    );
    expect(Number(after!.total)).toBe(Array.from({ length: productCount }, (_, i) => i % 50).reduce((a, q) => a + q, 0));
    expect(elapsed).toBeLessThan(budgetMs);
  }, 300_000);

  it(`changes ${volumeCount} levels and dispatches one event per level, a bounded number at a time`, async () => {
    // Every product has a level at 7 and gets 8 or more: every level changes.
    const target = await prepare(volumeCount, 0, 'p.n > 0 and ? > 0');
    const products = new Set(
      (await sql<{ id: string }>(`select product_id as id from stock_levels where warehouse_id = ?`, [target.id])).map(
        (r) => r.id,
      ),
    );
    let inFlight = 0;
    let peak = 0;
    let handled = 0;
    let lastAt = 0;
    const off = h.eventBus.on('inventory.adjusted.v1' as never, (async (payload: { productId: string }) => {
      if (!products.has(payload.productId)) return;
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setImmediate(resolve));
      inFlight -= 1;
      handled += 1;
      lastAt = performance.now();
    }) as never);
    // Every dispatch the bus is running, whatever event and handler — its own
    // ledger, read every 5 ms; the listener above sees only the dispatches that
    // have reached it past the module's own handlers.
    const busInFlight = (): number => (h.eventBus as unknown as { inFlight: Set<unknown> }).inFlight.size;
    // The bound is per completion: scenario 1's events, which its answer did
    // not wait for, must be through before this one is measured.
    await vi.waitFor(() => expect(busInFlight()).toBe(0), { timeout: 600_000, interval: 100 });
    let busPeak = 0;
    let answered = false;
    let busPeakAfterAnswer = 0;
    const sampler = setInterval(() => {
      const now = busInFlight();
      busPeak = Math.max(busPeak, now);
      if (answered) busPeakAfterAnswer = Math.max(busPeakAfterAnswer, now);
    }, 5);
    const t0 = performance.now();
    const { elapsed, counts } = await synchronise(target, volumeCount, Math.ceil(volumeCount / 1000), (n) => 8 + (n % 40));
    const answeredWith = handled;
    answered = true;
    await vi.waitFor(() => expect(handled).toBe(volumeCount), { timeout: 600_000, interval: 200 });
    off();
    clearInterval(sampler);
    const dispatch = lastAt - t0;
    // eslint-disable-next-line no-console
    console.log(
      `[perf] stock sync volume: ${volumeCount} changed levels — completion ${elapsed.toFixed(0)} ms, ` +
        `events handled when the answer arrived ${answeredWith}, all events handled ${dispatch.toFixed(0)} ms after the call, ` +
        `peak dispatches in flight ${busPeak} (bus, whole run), ${busPeakAfterAnswer} (bus, after the answer), ${peak} (at the listener)`,
      counts,
    );
    expect(counts['changed']).toBe(volumeCount);
    // 4 = the bound `inventory` keeps per completion (`STOCK_SYNC_EVENT_DISPATCH_CONCURRENCY`).
    expect(busPeakAfterAnswer).toBeLessThanOrEqual(4);
  }, 900_000);
});
