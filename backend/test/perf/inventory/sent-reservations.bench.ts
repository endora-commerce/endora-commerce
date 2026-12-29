// perf-weight: heavy — not yet measured on the CI runner; seeds 200 000 orders twice (2026-12-29).
import { performance } from 'node:perf_hooks';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedCrmOrder } from '../../helpers/seed-crm.js';
import { OrderItem } from '../../helpers/package-entities.js';

/**
 * Issue #3841 — the stock screens with the reservations of an upgraded shop.
 *
 * `stock_allocations.stock_level_id` is recorded from 0.118.0 on, so on the day a shop upgrades
 * every open allocation has none, and in a shop without an ERP that is a line of every order that
 * was not cancelled. Each scenario seeds, with SQL, `PERF_SENT_ALLOCATIONS` orders of one line
 * each, every line with an open allocation of 1 piece that records no stock row, in one warehouse;
 * four in five orders are sent or completed. Then it times, as an administrator:
 *
 * - a roster page of 25 products (`GET /api/v1/admin/inventory/levels?q=…&pageSize=25`);
 * - the product's *Inventory* tab: the roster of one product and its variant levels, which the tab
 *   asks for together.
 *
 * Two shapes of the same volume:
 * 1. spread — the lines over `PERF_SENT_PRODUCTS` products (default 2000: 100 lines each);
 * 2. concentrated — all lines of one product.
 *
 * Each figure is the median of `PERF_SENT_RUNS` runs after one warm-up.
 *
 * Tuning knobs (env):
 *   PERF_SENT_ALLOCATIONS — orders, lines and allocations per scenario (default 200000)
 *   PERF_SENT_PRODUCTS    — products of the spread scenario (default 2000)
 *   PERF_SENT_RUNS        — timed runs per figure (default 5)
 *   PERF_SENT_BUDGET_MS   — the budget of each figure of the spread scenario (default 500)
 *   PERF_RUN              — set to 'true' to run at all
 */
const shouldRun = process.env['PERF_RUN'] === 'true';
const allocations = Number(process.env['PERF_SENT_ALLOCATIONS'] ?? '200000');
const spreadProducts = Number(process.env['PERF_SENT_PRODUCTS'] ?? '2000');
const runs = Number(process.env['PERF_SENT_RUNS'] ?? '5');
const budgetMs = Number(process.env['PERF_SENT_BUDGET_MS'] ?? '500');
const ADMIN = { b2b_session: 'stub-admin-session' };

describe.skipIf(!shouldRun)('stock screens over the reservations of an upgraded shop (issue #3841)', () => {
  let h: BackendServerHandle;
  let templateOrderId = '';
  let templateItemId = '';
  const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
    h.em().getConnection().execute(text, params) as Promise<T[]>;

  async function columns(table: string): Promise<string[]> {
    return (
      await sql<{ column_name: string }>(
        `select column_name from information_schema.columns where table_schema = current_schema() and table_name = ? order by ordinal_position`,
        [table],
      )
    ).map((row) => row.column_name);
  }

  /** A warehouse, `products` products with a row each, and `allocations` one-line orders spread over them. */
  async function seed(products: number): Promise<{ tag: string; firstProductId: string }> {
    const tag = randomUUID().slice(0, 8);
    const warehouseId = randomUUID();
    await sql(`insert into warehouses (id, name, code, active, created_at, updated_at) values (?, ?, ?, true, now(), now())`, [
      warehouseId,
      `Sent bench ${tag}`,
      `sent-bench-${tag}`,
    ]);
    const productId = (n: string) => `md5(${n} || '-p-' || ?)::uuid`;
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
       select ${productId('g::text')}, 'SENTB-' || ? || '-' || lpad(g::text, 6, '0'), 'sentb-' || ? || '-' || g,
              'simple', 'active', 'Sent bench product', null, now(), now()
         from generate_series(1, ?) g`,
      [tag, tag, tag, products],
    );
    const orderCols = await columns('orders');
    const orderSelect = orderCols.map((col) => {
      if (col === 'id') return `md5(g::text || '-o-' || ?)::uuid`;
      if (col === 'business_id') return `'SB-' || ? || '-' || g`;
      // By the line's turn among its product's lines, so every product has orders of each kind.
      if (col === 'status') return `case (g / ?) % 5 when 0 then 'new' when 1 then 'completed' else 'shipment_sent' end`;
      return `t."${col}"`;
    });
    const orderParams = orderCols.flatMap((col): unknown[] => (col === 'id' || col === 'business_id' ? [tag] : col === 'status' ? [products] : []));
    await sql(
      `insert into orders (${orderCols.map((col) => `"${col}"`).join(', ')})
       select ${orderSelect.join(', ')} from orders t cross join generate_series(1, ?) g where t.id = ?`,
      [...orderParams, allocations, templateOrderId],
    );
    const itemCols = await columns('order_items');
    const itemSelect = itemCols.map((col) => {
      if (col === 'id') return `md5(g::text || '-i-' || ?)::uuid`;
      if (col === 'order_id') return `md5(g::text || '-o-' || ?)::uuid`;
      if (col === 'product_id') return `md5((1 + g % ?)::text || '-p-' || ?)::uuid`;
      return `t."${col}"`;
    });
    const itemParams = itemCols.flatMap((col): unknown[] => (col === 'id' || col === 'order_id' ? [tag] : col === 'product_id' ? [products, tag] : []));
    await sql(
      `insert into order_items (${itemCols.map((col) => `"${col}"`).join(', ')})
       select ${itemSelect.join(', ')} from order_items t cross join generate_series(1, ?) g where t.id = ?`,
      [...itemParams, allocations, templateItemId],
    );
    // Made before 0.118.0: no stock row and no variant recorded.
    await sql(
      `insert into stock_allocations (id, order_item_id, warehouse_id, stock_level_id, variant_id, quantity, is_backorder, created_at)
       select gen_random_uuid(), md5(g::text || '-i-' || ?)::uuid, ?, null, null, 1, false, now() from generate_series(1, ?) g`,
      [tag, warehouseId, allocations],
    );
    await sql(
      `insert into stock_levels (id, product_id, variant_id, warehouse_id, on_hand, reserved, created_at, updated_at)
       select gen_random_uuid(), ${productId('g::text')}, null, ?, ?, ?, now(), now() from generate_series(1, ?) g`,
      [tag, warehouseId, Math.ceil(allocations / products) + 10, Math.ceil(allocations / products), products],
    );
    await sql('analyze orders');
    await sql('analyze order_items');
    await sql('analyze stock_allocations');
    await sql('analyze stock_levels');
    const [first] = await sql<{ id: string }>(`select md5('1-p-' || ?)::uuid as id`, [tag]);
    return { tag, firstProductId: first!.id };
  }

  async function median(label: string, call: () => Promise<void>): Promise<number> {
    await call();
    const times: number[] = [];
    for (let i = 0; i < runs; i += 1) {
      const t0 = performance.now();
      await call();
      times.push(performance.now() - t0);
    }
    times.sort((a, b) => a - b);
    const mid = times[Math.floor(times.length / 2)]!;
    // eslint-disable-next-line no-console
    console.log(`[perf] ${label}: median ${mid.toFixed(0)} ms (runs ${times.map((t) => t.toFixed(0)).join(', ')})`);
    return mid;
  }

  const get = async (url: string): Promise<unknown> => {
    const res = await h.app.inject({ method: 'GET', url, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };

  async function measure(label: string, products: number): Promise<{ page: number; tab: number }> {
    const { tag, firstProductId } = await seed(products);
    const page = await median(`${label}: roster page of 25`, async () => {
      const body = (await get(`/api/v1/admin/inventory/levels?q=${encodeURIComponent(`SENTB-${tag}`)}&pageSize=25`)) as {
        items: Array<{ cumulativeReservedSent: number; cumulativeReserved: number }>;
      };
      expect(body.items).toHaveLength(Math.min(25, products));
      expect(body.items.every((item) => item.cumulativeReservedSent > 0 && item.cumulativeReservedSent < item.cumulativeReserved)).toBe(true);
    });
    const tab = await median(`${label}: Inventory tab (roster of the product + variant levels)`, async () => {
      await Promise.all([
        get(`/api/v1/admin/inventory/levels?productId=${firstProductId}`),
        get(`/api/v1/admin/inventory/products/${firstProductId}/variant-levels`),
      ]);
    });
    return { page, tab };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em().fork();
    templateOrderId = (await seedCrmOrder(em, { status: 'new' })).id;
    const [product] = await sql<{ id: string }>(`select id from products limit 1`);
    const item = em.create(OrderItem, {
      orderId: templateOrderId,
      productId: product!.id,
      productSnapshot: { sku: 'BENCH', name: 'Bench', primaryAssetUrl: null },
      quantity: 1,
      unitPrice: '10.0000',
      taxRate: '0.2300',
      lineTotal: '10.00',
    });
    await em.persist(item).flush();
    templateItemId = item.id;
  }, 300_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it(`answers a page of 25 and the Inventory tab within ${budgetMs} ms over ${allocations} allocations of ${spreadProducts} products`, async () => {
    const { page, tab } = await measure(`spread (${allocations} allocations over ${spreadProducts} products)`, spreadProducts);
    expect(page).toBeLessThan(budgetMs);
    expect(tab).toBeLessThan(budgetMs);
  }, 900_000);

  it(`measures ${allocations} allocations of one product`, async () => {
    await measure(`concentrated (${allocations} allocations of 1 product)`, 1);
  }, 900_000);
});
