import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { priceWalkCorpus, PRICE_WALK_CHANNEL, PRICE_WALK_ORG_A, type PriceWalkItem } from '../../helpers/price-walk-corpus.js';
import { seedPriceBookSql } from '../../helpers/price-book-sql.js';
import { countRebuildRequests, settlePriceSurface, warmPriceSort } from '../../helpers/price-surface.js';
import { statementsDuring } from '../../helpers/statement-tap.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3437 — a price range in the default order answers full pages. The
 * matching products are found from the stored prices, so a page is short only
 * where the list ends, and a range nothing matches says so on the first request.
 *
 * Every range here is one no seeded product is priced in, because the count and
 * the facets take no text query.
 */
const RANGE = '&minPrice=7100&maxPrice=7199';

describe('a price range answers full pages (issue #3437)', () => {
  let h: BackendServerHandle;
  let w: ReturnType<typeof priceWalkCorpus>;

  /** `inside` products priced in the range, older than the `outside` ones that are not. */
  const corpus = (inside: number, outside: number): PriceWalkItem[] => [
    ...Array.from({ length: outside }, (_, i) => ({ key: `OUT${String(i).padStart(3, '0')}`, price: '20.00', age: i })),
    ...Array.from({ length: inside }, (_, i) => ({ key: `IN${String(i).padStart(2, '0')}`, price: `71${String(i).padStart(2, '0')}.00`, age: 1000 + i })),
  ];

  async function get<T>(url: string, cookies?: Record<string, string>): Promise<{ status: number; body: T }> {
    const res = await h.app.inject({ method: 'GET', url, headers: PRICE_WALK_CHANNEL, ...(cookies ? { cookies } : {}) });
    return { status: res.statusCode, body: res.json() as T };
  }
  const total = async (query: string, cookies?: Record<string, string>) =>
    (await get<{ totalItems: number | null }>(`/api/v1/catalog/product-count?${query.replace(/^&/, '')}`, cookies)).body.totalItems;

  beforeAll(async () => {
    h = await setupBackendServer();
    w = priceWalkCorpus(h);
    await w.init();
  }, 60_000);

  afterAll(async () => {
    await w.clear();
    await teardownBackendServer(h);
  });

  it.each(['', '&sort=name'])('fills every page although hundreds of newer products are out of range (%s)', async (sort) => {
    await w.seed(corpus(12, 120));
    const first = await w.page(`&limit=5${RANGE}${sort}`);
    expect(first.data.map((d) => d.sku)).toEqual(['IN00', 'IN01', 'IN02', 'IN03', 'IN04'].map(w.skuOf));
    const walked = await w.walk({ limit: 5, query: `${RANGE}${sort}` });
    expect(walked).toMatchObject({ ended: true, pages: 3 });
    expect(walked.skus).toEqual(corpus(12, 0).map((i) => w.skuOf(i.key)));
  });

  it('says on the first request that nothing matches', async () => {
    await w.seed(corpus(0, 120));
    const page = await w.page(`&limit=5${RANGE}`);
    expect(page.data).toEqual([]);
    expect(page.pagination).toMatchObject({ hasMore: false, cursor: null });
    expect(await total(RANGE)).toBe(0);
  });

  it('costs the same number of statements however many products are out of range', async () => {
    const cost = async (outside: number) => {
      await w.seed(corpus(12, outside));
      await w.page(`&limit=5${RANGE}`);
      const { statements } = await statementsDuring(h.em(), () => w.page(`&limit=5${RANGE}`));
      return statements.length;
    };
    expect(await cost(120)).toBe(await cost(0));
  });

  it('a product the viewer may not see changes neither the total nor the pages', async () => {
    const visible = corpus(12, 30);
    const hidden: PriceWalkItem[] = Array.from({ length: 7 }, (_, i) => ({
      key: `HID${i}`,
      price: `71${String(i * 2).padStart(2, '0')}.50`,
      age: 1000 + i,
      hidden: true,
    }));
    const observe = async () => {
      const pages: string[][] = [];
      let cursor = '';
      for (;;) {
        const page = await w.page(`&limit=5${RANGE}${cursor}`);
        pages.push(page.data.map((d) => d.sku));
        if (!page.pagination.hasMore) return { pages, total: await total(RANGE) };
        cursor = `&cursor=${encodeURIComponent(page.pagination.cursor!)}`;
      }
    };
    await w.seed(visible);
    const without = await observe();
    await w.seed([...visible, ...hidden]);
    expect(await observe()).toEqual(without);
    expect(without).toMatchObject({ total: 12 });
    expect(without.pages.map((p) => p.length)).toEqual([5, 5, 2]);
  });

  it('a product whose price is not shown takes no part in the range or the total', async () => {
    await w.seed(corpus(6, 30));
    await w.withhold('IN02');
    // Its card is withheld at once; the stored prices follow with the worker.
    expect((await w.walk({ limit: 5, query: RANGE })).skus).not.toContain(w.skuOf('IN02'));
    await h.em().getConnection().execute(
      `update "price_profiles" set "stale" = true where "sales_channel_id" = (select "id" from "sales_channels" where "code" = ?)`,
      [PRICE_WALK_CHANNEL['x-sales-channel']],
    );
    await settlePriceSurface(h);
    expect(await total(RANGE)).toBe(5);
  });

  it('reads a buyer’s own prices, in the pages and in the total', async () => {
    const viewers = [undefined, PRICE_WALK_ORG_A];
    await w.seed(corpus(6, 40), viewers);
    // The buyer pays 7150 for a product everyone pays 20 for, and 30 for one everyone pays 7100 for.
    const bookId = await seedPriceBookSql(h.em(), {
      id: randomUUID(),
      name: 'Price range buyer book',
      audience: { organizations: [TEST_ORGANIZATION_ID] },
      rows: [
        { productId: w.idOf('OUT039'), fixed: '7150.00' },
        { productId: w.idOf('IN00'), fixed: '30.00' },
      ],
    });
    try {
      await w.reprice('OUT000', '20.00');
      await w.dropRetailProfiles();
      await warmPriceSort(h, viewers.map((cookies) => ({ headers: PRICE_WALK_CHANNEL, cookies })));
      const own = await w.walk({ limit: 5, query: RANGE, cookies: PRICE_WALK_ORG_A });
      expect(own.skus).toEqual(['OUT039', 'IN01', 'IN02', 'IN03', 'IN04', 'IN05'].map(w.skuOf));
      expect(await total(RANGE, PRICE_WALK_ORG_A)).toBe(6);
      expect((await w.walk({ limit: 5, query: RANGE })).skus).toEqual(corpus(6, 0).map((i) => w.skuOf(i.key)));
      expect(await total('&minPrice=7149&maxPrice=7151')).toBe(0);
      expect(await total('&minPrice=7149&maxPrice=7151', PRICE_WALK_ORG_A)).toBe(1);
    } finally {
      for (const table of ['price_list_product_lines', 'price_list_matrix_entries', 'sales_channel_price_lists', 'price_list_audience_members']) {
        await h.em().getConnection().execute(`delete from "${table}" where "price_list_id" = ?`, [bookId]);
      }
      await h.em().getConnection().execute(`delete from "price_lists" where "id" = ?`, [bookId]);
    }
  });

  it('never answers an empty page while later pages have cards, though every newer price moved', async () => {
    await w.seed(corpus(80, 0));
    // The stored prices still say 71xx; the live price of the 70 newest does not.
    for (let i = 0; i < 70; i += 1) await w.reprice(`IN${String(i).padStart(2, '0')}`, '20.00');
    const walked: number[] = [];
    let cursor = '';
    for (;;) {
      const page = await w.page(`&limit=5${RANGE}${cursor}`);
      walked.push(page.data.length);
      if (!page.pagination.hasMore) break;
      cursor = `&cursor=${encodeURIComponent(page.pagination.cursor!)}`;
    }
    expect(walked).toEqual([5, 5]);
  });

  it('counts with the category, the attribute filters and the range together, as the list shows them', async () => {
    await w.seed(corpus(6, 6));
    const attribute = await get<{ data: Array<{ attributeKey: string; options?: Array<{ value: string; count: number }> }> }>('/api/v1/catalog/filters');
    const facet = attribute.body.data.find((f) => (f.options?.length ?? 0) > 0)!;
    const value = facet.options![0]!.value;
    const sql = (statement: string, params: unknown[] = []) => h.em().getConnection().execute(statement, params);
    for (const key of ['IN00', 'IN03', 'OUT001']) {
      await sql(`update "products" set "attribute_values" = jsonb_build_object(?::text, ?::text) where "id" = ?`, [facet.attributeKey, value, w.idOf(key)]);
    }
    const narrowed = `${RANGE}&filter[attr.${facet.attributeKey}]=${encodeURIComponent(value)}`;
    expect((await w.walk({ limit: 5, query: narrowed })).skus).toEqual(['IN00', 'IN03'].map(w.skuOf));
    expect(await total(narrowed)).toBe(2);
    const facets = await get<{ data: Array<{ attributeKey: string; options?: Array<{ value: string; count: number }> }> }>(
      `/api/v1/catalog/filters?${RANGE.slice(1)}`,
    );
    expect(facets.body.data.find((f) => f.attributeKey === facet.attributeKey)?.options).toMatchObject([{ value, count: 2 }]);
  });

  it('without stored prices walks the list as before, with no total, and asks for them', async () => {
    await w.seed(corpus(3, 10));
    await w.dropRetailProfiles();
    const asked = countRebuildRequests(h);
    try {
      expect((await w.walk({ limit: 5, query: RANGE })).skus).toEqual(['IN00', 'IN01', 'IN02'].map(w.skuOf));
      expect(await total(RANGE)).toBeNull();
      expect(asked.count).toBeGreaterThan(0);
    } finally {
      asked.restore();
    }
  });

  it('refuses a count and facets by price as the list does', async () => {
    for (const path of ['products', 'product-count', 'filters']) {
      const hiddenPrices = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/${path}?minPrice=1`, headers: { 'x-sales-channel': 'pl_b2b_vip' } });
      expect([path, hiddenPrices.statusCode, (hiddenPrices.json() as { error: { code: string } }).error.code]).toEqual([path, 400, 'PRICE_ORDERING_UNAVAILABLE']);
      const upsideDown = await get<{ error: { code: string } }>(`/api/v1/catalog/${path}?minPrice=5&maxPrice=1`);
      expect([path, upsideDown.status, upsideDown.body.error.code]).toEqual([path, 400, 'PRICE_RANGE_INVALID']);
    }
  });
});
