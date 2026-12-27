import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { priceWalkCorpus, PRICE_WALK_CHANNEL, PRICE_WALK_ORG_A, type PriceWalkItem, type PriceWalkPage } from '../../helpers/price-walk-corpus.js';
import { seedPriceBookSql } from '../../helpers/price-book-sql.js';
import { countRebuildRequests, settlePriceSurface, warmPriceSort } from '../../helpers/price-surface.js';
import { statementsDuring } from '../../helpers/statement-tap.js';
import { STORED_PRICE_READ_AHEAD } from '../../../../packages/modules/catalog/src/backend/services/catalog-query.service.js';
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

  it.each(['a mark on the product', 'a mark on every product'])(
    'a price hidden a moment ago takes no part in the range or the total, before and after the worker (%s)',
    async (mark) => {
      await w.seed(corpus(6, 30));
      const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
      const channel = `"sales_channel_id" = (select "id" from "sales_channels" where "code" = '${PRICE_WALK_CHANNEL['x-sales-channel']}')`;
      await w.withhold('IN02');
      // What the override's own write marks, which the corpus helper does not write.
      if (mark === 'a mark on every product') await sql(`update "price_profiles" set "stale" = true where ${channel}`);
      else {
        await sql(
          `insert into "price_profile_stale_products" ("profile_id", "product_id") select "id", ? from "price_profiles" where ${channel}`,
          [w.idOf('IN02')],
        );
      }
      const shown = ['IN00', 'IN01', 'IN03', 'IN04', 'IN05'].map(w.skuOf);
      expect((await w.walk({ limit: 5, query: RANGE })).skus).toEqual(shown);
      expect(await total(RANGE)).toBe(5);
      await settlePriceSurface(h);
      expect((await w.walk({ limit: 5, query: RANGE })).skus).toEqual(shown);
      expect(await total(RANGE)).toBe(5);
    },
  );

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
    const moved = Array.from({ length: 70 }, (_, i) => w.idOf(`IN${String(i).padStart(2, '0')}`));
    await h.em().getConnection().execute(
      `update "price_list_matrix_entries" set "amount" = 20 where "product_id" in (${moved.map(() => '?').join(', ')})`,
      moved,
    );
    await w.reprice('IN00', '20.00'); // tells the engine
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

  it('ends the search of a catalogue repriced a moment ago, and the next page goes on', async () => {
    await w.seed(corpus(3, 0));
    const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
    const [base] = (await sql(`select "price_list_id" as "id" from "price_list_matrix_entries" where "product_id" = ?`, [w.idOf('IN00')])) as Array<{ id: string }>;
    const many = `from "products" where "sku" like 'PRMOVED-%'`;
    try {
      // Newer than the corpus, stored at 7150 and priced at 20 since.
      await sql(`insert into "products" ("id","sku","slug","type","status","name","description","visibility","attribute_values","created_at","updated_at")
        select gen_random_uuid(), 'PRMOVED-' || g, 'prmoved-' || g, 'simple', 'active', '{"en-US":"M"}', '{}', 'public', '{}', now() - make_interval(secs => g), now()
          from generate_series(1, ${String(STORED_PRICE_READ_AHEAD + 50)}) g`);
      await sql(`insert into "sales_channel_products" ("sales_channel_id","product_id")
        select c."id", p."id" from "sales_channels" c, "products" p where c."code" = ? and p."sku" like 'PRMOVED-%' on conflict do nothing`, [PRICE_WALK_CHANNEL['x-sales-channel']]);
      await sql(`insert into "price_list_matrix_entries" ("id","price_list_id","product_id","min_quantity","price_type","amount","created_at","updated_at")
        select gen_random_uuid(), ?, "id", 1, 'fixed', 7150, now(), now() ${many}`, [base!.id]);
      await w.dropRetailProfiles();
      await warmPriceSort(h, [{ headers: PRICE_WALK_CHANNEL }]);
      await sql(`update "price_list_matrix_entries" set "amount" = 20 where "product_id" in (select "id" ${many})`);
      await w.reprice('IN00', '7100.00'); // tells the engine

      const page = (cursor = '') => get<PriceWalkPage>(`/api/v1/catalog/products?limit=5${RANGE}${cursor}`);
      const { result: first, statements } = await statementsDuring(h.em(), () => page());
      expect(first.body.data).toEqual([]);
      expect(first.body.pagination).toMatchObject({ hasMore: true, cursor: expect.any(String) as unknown });
      // The first chunk and one read-ahead: the matches are gathered at most twice.
      expect(statements.filter((s) => /from "products".*unnest\(array\(select/s.test(s.text))).toHaveLength(2);
      const second = await page(`&cursor=${encodeURIComponent(first.body.pagination.cursor!)}`);
      expect(second.body.data.map((d) => d.sku)).toEqual(['IN00', 'IN01', 'IN02'].map(w.skuOf));
      expect(second.body.pagination.hasMore).toBe(false);
    } finally {
      await sql(`delete from "price_list_matrix_entries" where "product_id" in (select "id" ${many})`);
      await sql(`delete from "price_profile_prices" where "product_id" in (select "id" ${many})`);
      await sql(`delete ${many}`);
    }
  });

  it('goes on past products deleted while the page was searched', async () => {
    const at = (key: string, n: number, age: number): PriceWalkItem[] =>
      Array.from({ length: n }, (_, i) => ({ key: `${key}${i}`, price: `7150.0${i}`, age: age + i }));
    // A first chunk repriced out of the range, a slice deleted after it was named, then three cards.
    await w.seed([...at('MOVED', 6, 0), ...at('GONE', 6, 100), ...at('KEPT', 3, 200)]);
    for (let i = 0; i < 6; i += 1) await w.reprice(`MOVED${i}`, '20.00');
    const gone = Array.from({ length: 6 }, (_, i) => w.idOf(`GONE${i}`));
    const em = h.em();
    const proto = Object.getPrototypeOf(em) as { find: (...args: unknown[]) => Promise<unknown> };
    const find = proto.find;
    let deleted = false;
    const spy = vi.spyOn(proto, 'find').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const ids = (args[1] as { id?: { $in?: string[] } } | undefined)?.id?.$in;
      if (!deleted && ids?.includes(gone[0]!)) {
        deleted = true;
        for (const [table, column] of [['price_list_matrix_entries', 'product_id'], ['price_profile_prices', 'product_id'], ['products', 'id']]) {
          await em.getConnection().execute(`delete from "${table}" where "${column}" = any(?::uuid[])`, [`{${gone.join(',')}}`]);
        }
      }
      return find.apply(this, args);
    });
    try {
      const page = await w.page(`&limit=5${RANGE}`);
      expect(deleted).toBe(true);
      expect(page.data.map((d) => d.sku)).toEqual(['KEPT0', 'KEPT1', 'KEPT2'].map(w.skuOf));
      expect(page.pagination.hasMore).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });

  it('finds more than a thousand matching products as it finds few', async () => {
    const viewers = [undefined, PRICE_WALK_ORG_A];
    await w.seed(corpus(0, 1), viewers);
    const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
    const [base] = (await sql(`select "price_list_id" as "id" from "price_list_matrix_entries" where "product_id" = ?`, [w.idOf('OUT000')])) as Array<{ id: string }>;
    const bookId = await seedPriceBookSql(h.em(), { id: randomUUID(), name: 'Price range wide book', audience: { organizations: [TEST_ORGANIZATION_ID] }, rows: [] });
    try {
      // 1 200 products from 7100.00 to 7111.99; the buyer's own price takes 300 of them out.
      await sql(`insert into "products" ("id","sku","slug","type","status","name","description","visibility","attribute_values","created_at","updated_at")
        select gen_random_uuid(), 'PRWIDE-' || g, 'prwide-' || g, 'simple', 'active', '{"en-US":"W"}', '{}', 'public', '{}', now() - make_interval(secs => g), now() from generate_series(0, 1199) g`);
      await sql(`insert into "sales_channel_products" ("sales_channel_id","product_id")
        select c."id", p."id" from "sales_channels" c, "products" p where c."code" = ? and p."sku" like 'PRWIDE-%' on conflict do nothing`, [PRICE_WALK_CHANNEL['x-sales-channel']]);
      const price = `insert into "price_list_matrix_entries" ("id","price_list_id","product_id","min_quantity","price_type","amount","created_at","updated_at")
        select gen_random_uuid(), ?, "id", 1, 'fixed', %, now(), now() from "products" where "sku" like 'PRWIDE-%'`;
      await sql(price.replace('%', `7100 + split_part("sku", '-', 2)::int / 100.0`), [base!.id]);
      await sql(`${price.replace('%', '30')} and split_part("sku", '-', 2)::int % 4 = 0`, [bookId]);
      await w.dropRetailProfiles();
      await warmPriceSort(h, viewers.map((cookies) => ({ headers: PRICE_WALK_CHANNEL, cookies })));
      for (const [cookies, expected] of [[undefined, 1200], [PRICE_WALK_ORG_A, 900]] as const) {
        expect(await total('&minPrice=7100&maxPrice=7111.99', cookies)).toBe(expected);
        // Each half is few enough to be named one by one, and they add up to the whole.
        expect(await total('&minPrice=7100&maxPrice=7105.99', cookies)).toBe(expected / 2);
        expect(await total('&minPrice=7106&maxPrice=7111.99', cookies)).toBe(expected / 2);
        expect(await total('&minPrice=7100', cookies)).toBeGreaterThanOrEqual(expected);
        const { body } = await get<{ data: Array<{ sku: string }> }>('/api/v1/catalog/products?limit=8&minPrice=7100&maxPrice=7111.99', cookies);
        const skus = body.data.map((d) => d.sku);
        expect(skus).toEqual(Array.from({ length: 1200 }, (_, i) => i).filter((i) => !cookies || i % 4 !== 0).slice(0, 8).map((i) => `PRWIDE-${i}`));
      }
    } finally {
      await sql(`delete from "price_list_product_lines" where "product_id" in (select "id" from "products" where "sku" like 'PRWIDE-%')`);
      await sql(`delete from "price_list_matrix_entries" where "product_id" in (select "id" from "products" where "sku" like 'PRWIDE-%')`);
      await sql(`delete from "price_profile_prices" where "product_id" in (select "id" from "products" where "sku" like 'PRWIDE-%')`);
      await sql(`delete from "products" where "sku" like 'PRWIDE-%'`);
      await sql(`delete from "price_list_audience_members" where "price_list_id" = ?`, [bookId]);
      await sql(`delete from "sales_channel_price_lists" where "price_list_id" = ?`, [bookId]);
      await sql(`delete from "price_lists" where "id" = ?`, [bookId]);
    }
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
