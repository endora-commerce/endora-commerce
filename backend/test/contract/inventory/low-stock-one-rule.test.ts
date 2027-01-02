import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { InventoryStockReadPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #4013 — one rule says whether a product is low: the mark of the stock list, its *low*
 * filter and its count, the *low* filter of the catalogue's products, the report and the e-mails.
 * The filters ask in SQL and the rest in the process, so every product below is asked of both.
 *
 * Warehouse A has a default threshold of 5; warehouse B has none.
 */
interface Case {
  readonly name: string;
  readonly mode: 'cumulative' | 'per_warehouse';
  /** The product's own threshold. */
  readonly own?: number;
  readonly managed?: false;
  readonly stock: { readonly A?: number; readonly B?: number };
  /** The product's thresholds per warehouse. */
  readonly thresholds?: { readonly A?: number; readonly B?: number };
  readonly low: boolean;
  /** In the report: low, or down to 0. */
  readonly reported: boolean;
}

const CASES: readonly Case[] = [
  { name: 'shared, at its threshold', mode: 'cumulative', own: 5, stock: { A: 4, B: 1 }, low: true, reported: true },
  { name: 'shared, above its threshold', mode: 'cumulative', own: 5, stock: { A: 1, B: 9 }, low: false, reported: false },
  { name: 'shared, down to 0', mode: 'cumulative', own: 5, stock: { A: 0, B: 0 }, low: false, reported: true },
  { name: 'shared, its thresholds per warehouse unused', mode: 'cumulative', own: 5, stock: { A: 8 }, thresholds: { A: 10 }, low: false, reported: false },
  { name: 'shared, the default of a warehouse', mode: 'cumulative', stock: { A: 2, B: 2 }, low: true, reported: true },
  { name: 'shared, above the default of a warehouse', mode: 'cumulative', stock: { A: 2, B: 9 }, low: false, reported: false },
  { name: 'shared, in a warehouse without a default', mode: 'cumulative', stock: { B: 1 }, low: false, reported: false },
  { name: 'per warehouse, at the threshold of one', mode: 'per_warehouse', stock: { A: 10, B: 90 }, thresholds: { A: 10 }, low: true, reported: true },
  { name: 'per warehouse, the default of one', mode: 'per_warehouse', stock: { A: 4, B: 90 }, low: true, reported: true },
  { name: 'per warehouse, its own threshold before the default', mode: 'per_warehouse', stock: { A: 4 }, thresholds: { A: 2 }, low: false, reported: false },
  { name: 'per warehouse, one down to 0', mode: 'per_warehouse', stock: { A: 0, B: 90 }, low: false, reported: true },
  { name: 'per warehouse, a shared threshold left behind', mode: 'per_warehouse', own: 500, stock: { A: 9, B: 9 }, low: false, reported: false },
  { name: 'per warehouse, no threshold anywhere', mode: 'per_warehouse', own: 500, stock: { B: 1 }, low: false, reported: false },
  { name: 'stock not managed', mode: 'cumulative', own: 5, managed: false, stock: { A: 1 }, low: false, reported: false },
];

interface ReportRow {
  productId: string;
  cumulativeOnHand: number;
  lowStockThreshold: number | null;
  lowStockThresholdMode: string;
  warehouses: Array<{ warehouseId: string; onHand: number; threshold: number }>;
}

describe('low stock: one rule for the list, the filters, the report and the e-mails (issue #4013)', () => {
  let h: BackendServerHandle;
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };
  const run = randomUUID().slice(0, 8);
  const warehouse = { A: randomUUID(), B: randomUUID() };
  const ids = new Map<string, string>();
  const recipient = `low-${run}@example.test`;

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];
  const get = async <T>(url: string): Promise<T> => {
    const res = await h.app.inject({ method: 'GET', url, ...admin });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as T;
  };

  async function product(name: string, one: Omit<Case, 'name' | 'low' | 'reported'>): Promise<string> {
    const sku = `LOW-${run}-${ids.size}`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/products',
      ...admin,
      payload: { sku, type: 'simple', name, description: 'd', categoryIds: [], attributeValues: {}, visibility: 'public', status: 'active' },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    ids.set(name, id);
    await sql(`update products set manage_stock = ?, low_stock_threshold = ?, low_stock_threshold_mode = ? where id = ?`, [
      one.managed ?? true,
      one.own ?? null,
      one.mode,
      id,
    ]);
    for (const [at, onHand] of Object.entries(one.stock)) await setOnHand(id, at as 'A' | 'B', onHand);
    for (const [at, threshold] of Object.entries(one.thresholds ?? {})) {
      await sql(
        `insert into product_warehouse_low_stock_thresholds (product_id, warehouse_id, threshold, created_at, updated_at) values (?, ?, ?, now(), now())`,
        [id, warehouse[at as 'A' | 'B'], threshold],
      );
    }
    return id;
  }
  async function setOnHand(productId: string, at: 'A' | 'B', onHand: number): Promise<void> {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/inventory/levels',
      ...admin,
      payload: { productId, warehouseId: warehouse[at], onHand },
    });
    expect(res.statusCode, res.body).toBe(200);
  }
  const named = (found: readonly string[]): string[] => CASES.map((one) => one.name).filter((name) => found.includes(ids.get(name)!));
  const expected = (key: 'low' | 'reported'): string[] => CASES.filter((one) => one[key]).map((one) => one.name);
  const report = async (): Promise<ReportRow[]> => (await get<{ items: ReportRow[] }>('/api/v1/admin/inventory/low-stock')).items;

  beforeAll(async () => {
    vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', recipient);
    h = await setupBackendServer();
    for (const at of ['A', 'B'] as const) {
      await sql(
        `insert into warehouses (id, code, name, default_low_stock_threshold, created_at, updated_at) values (?, ?, ?, ?, now(), now())`,
        [warehouse[at], `${at.toLowerCase()}-${run}`, `Warehouse ${at}`, at === 'A' ? 5 : null],
      );
    }
    for (const one of CASES) await product(one.name, one);
  });
  afterAll(async () => {
    vi.unstubAllEnvs();
    if (h) await teardownBackendServer(h);
  });

  it('marks the same products in the stock list as its filter finds', async () => {
    type Roster = { items: Array<{ productId: string; isLowStock: boolean }>; total: number };
    const all = await get<Roster>(`/api/v1/admin/inventory/levels?q=LOW-${run}&pageSize=100`);
    expect(all.items).toHaveLength(CASES.length);
    expect(named(all.items.filter((row) => row.isLowStock).map((row) => row.productId))).toEqual(expected('low'));

    const filtered = await get<Roster>(`/api/v1/admin/inventory/levels?q=LOW-${run}&pageSize=100&low=1`);
    expect(named(filtered.items.map((row) => row.productId))).toEqual(expected('low'));
    expect(filtered.total).toBe(expected('low').length);
  });

  it('answers the home page the first products of the report, and refuses a limit that is none', async () => {
    const path = '/api/v1/admin/inventory/low-stock';
    const first = await get<{ items: ReportRow[] }>(`${path}?recent=true&limit=2`);
    expect(first.items).toEqual((await report()).slice(0, 2));
    for (const query of ['limit=0', 'limit=abc', 'recent=yes']) {
      expect((await h.app.inject({ method: 'GET', url: `${path}?${query}`, ...admin })).statusCode, query).toBe(400);
    }
    const figures = await get<object>('/api/v1/admin/inventory');
    expect(await get<object>('/api/v1/admin/inventory?recent=true')).toEqual(figures);
  });

  it('reads the stock once for those who open the home page together', async () => {
    const service = (h.container.resolve('inventory') as { handle: { lowStockAlertService: { listLowStock(): Promise<unknown> } } }).handle.lowStockAlertService;
    const read = vi.spyOn(service, 'listLowStock');
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000); // What an earlier case asked is no longer kept.
    try {
      const url = '/api/v1/admin/inventory/low-stock?recent=true&limit=5';
      const answers = await Promise.all(Array.from({ length: 8 }, () => h.app.inject({ method: 'GET', url, ...admin })));
      expect(answers.map((one) => one.statusCode)).toEqual(Array(8).fill(200));
      expect(read).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('finds them with the filter of the catalogue`s products', async () => {
    const { data } = await get<{ data: Array<{ id: string }> }>(`/api/v1/admin/catalog/products?q=LOW-${run}&pageSize=100&stock=low`);
    expect(named(data.map((row) => row.id))).toEqual(expected('low'));
  });

  it('counts them on the landing page', async () => {
    const count = async (): Promise<number> => (await get<{ data: { lowStockCount: number } }>('/api/v1/admin/inventory')).data.lowStockCount;
    const before = await count();
    const marked = expected('low').map((name) => ids.get(name)!);
    await sql(`update products set manage_stock = false where id = any(?::uuid[])`, [`{${marked.join(',')}}`]);
    expect(before - (await count())).toBe(marked.length);
    await sql(`update products set manage_stock = true where id = any(?::uuid[])`, [`{${marked.join(',')}}`]);
  });

  it('reports them, and those that are down to 0, with the warehouses concerned', async () => {
    const rows = await report();
    expect(named(rows.map((row) => row.productId))).toEqual(expected('reported'));
    const of = (name: string): ReportRow => rows.find((row) => row.productId === ids.get(name))!;
    expect(of('shared, the default of a warehouse')).toMatchObject({ cumulativeOnHand: 4, lowStockThreshold: 5, lowStockThresholdMode: 'cumulative', warehouses: [] });
    expect(of('per warehouse, at the threshold of one')).toMatchObject({
      cumulativeOnHand: 100,
      lowStockThreshold: null,
      lowStockThresholdMode: 'per_warehouse',
      warehouses: [{ warehouseId: warehouse.A, onHand: 10, threshold: 10 }],
    });
  });

  it('judges every product as shared for a caller that does not name the column of the mode', () => {
    const port = (h.container.cradle as never as { inventoryStockReadPort: InventoryStockReadPort }).inventoryStockReadPort;
    const columns = { productId: '"products"."id"', manageStock: '"products"."manage_stock"', lowStockThreshold: '"products"."low_stock_threshold"' };
    expect(port.stockStatePredicate('low', columns).sql).not.toContain('per_warehouse');
  });

  describe('the e-mail', () => {
    const alertsOf = async (productId: string): Promise<number> =>
      Number(
        (await sql<{ count: string }>(`select count(*) as count from email_deliveries where recipient = ? and message_id like ?`, [recipient, `%low-stock:${productId}:%`]))[0]!.count,
      );

    it('goes out once when a warehouse reaches its threshold, and again only after it was above it', async () => {
      const id = await product('mail, per warehouse', { mode: 'per_warehouse', stock: { A: 20, B: 20 }, thresholds: { B: 3 } });
      await setOnHand(id, 'A', 4); // the default of the warehouse
      await vi.waitFor(async () => expect(await alertsOf(id)).toBe(1));
      await setOnHand(id, 'A', 2); // still low
      await setOnHand(id, 'B', 10); // above its threshold
      await setOnHand(id, 'B', 0); // straight to 0
      await vi.waitFor(async () => expect(await alertsOf(id)).toBe(2));
      await setOnHand(id, 'A', 9);
      await setOnHand(id, 'A', 5);
      await vi.waitFor(async () => expect(await alertsOf(id)).toBe(3));
    });

    it('goes out for the default of a warehouse when the product has no threshold of its own', async () => {
      const id = await product('mail, default', { mode: 'cumulative', stock: { A: 20 } });
      await setOnHand(id, 'A', 5);
      await vi.waitFor(async () => expect(await alertsOf(id)).toBe(1));
    });

    it('does not read a shared threshold left behind', async () => {
      const silent = await product('mail, left behind', { mode: 'per_warehouse', own: 15, stock: { B: 20 } });
      await setOnHand(silent, 'B', 2);
      const loud = await product('mail, after it', { mode: 'cumulative', own: 15, stock: { B: 20 } });
      await setOnHand(loud, 'B', 2);
      await vi.waitFor(async () => expect(await alertsOf(loud)).toBe(1));
      expect(await alertsOf(silent)).toBe(0);
    });
  });
});
