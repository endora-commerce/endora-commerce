// perf-weight: heavy — a 100 000-product catalogue with prices and ratings; about two minutes of fixture.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ensureBaseBookSql } from '../../helpers/price-book-sql.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { PricingService } from '../../../../packages/modules/price_lists/src/backend/services/pricing-service.js';

/**
 * Issue #2678 — a page of a listing ordered by rating, beside the same page ordered by price, over one
 * catalogue: `PERF_CORPUS_SIZE` products (default 100 000), each with a price, every
 * `PERF_RATED_EVERY`th (default 5) with ratings in two languages on two channels.
 *
 * Every request goes through the route, so the cards' own reads are in both figures. The later pages
 * are read from cursors in the middle and at the end of the rated products, and inside the unrated.
 *
 *   PERF_RUN=true to run; PERF_ITERATIONS (default 30); PERF_POOL=shared counts both channels'
 *   ratings; PERF_RATING_FACTOR (default 2.5), how many times the price order's median the rating
 *   order's may be before the bench fails.
 *
 * **Measured 2026-12-29** (a cloud container with 4 cores, local PostgreSQL), medians in ms:
 *
 *   |                         | price | 20 000 rated | 20 000 rated, shared | 2 000 rated |
 *   | first page              |    35 |           55 |                   69 |          34 |
 *   | second page             |    37 |           57 |                   69 |          33 |
 *   | where the rated end     |     – |           66 |                   82 |          38 |
 *   | in a category of 14 000 |    77 |           60 |                   70 |          39 |
 *   | price range 100–400     |    35 |           85 |                   94 |          64 |
 *
 * The ratings of every rated product are summed at each read, 20 to 28 ms of the 20 000's, and that
 * part grows with their number. The order by name took 281 ms on the same data.
 */

const productCount = Number(process.env['PERF_CORPUS_SIZE'] ?? '100000');
const iterations = Number(process.env['PERF_ITERATIONS'] ?? '30');
const ratedEvery = Number(process.env['PERF_RATED_EVERY'] ?? '5');
const factor = Number(process.env['PERF_RATING_FACTOR'] ?? '2.5');
const shouldRun = process.env['PERF_RUN'] === 'true';
const HEADERS = { 'x-sales-channel': 'pl_retail' };
const CATEGORY = 'i2678-perf-seventh';

const quantile = (samples: number[], q: number): number => [...samples].sort((a, b) => a - b)[Math.floor(samples.length * q)]!;

describe.skipIf(!shouldRun)('a listing ordered by rating against one ordered by price (issue #2678)', () => {
  let h: BackendServerHandle;
  const results: string[] = [];
  const execute = <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
    h.em().getConnection().execute<T[]>(statement, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    const retail = await h.em().findOneOrFail(SalesChannel, { code: 'pl_retail' });
    const vip = await h.em().findOneOrFail(SalesChannel, { code: 'pl_b2b_vip' });
    await execute(
      `insert into products (id, sku, slug, type, status, name, description, visibility, attribute_values, allowed_organization_ids, created_at, updated_at)
       select gen_random_uuid(), 'I2678P-' || g, 'i2678p-' || g, 'simple', 'active', 'Perf ' || g, 'x', 'public', '{}'::jsonb, '[]'::jsonb,
              timestamptz '2031-01-01 00:00:00+00' - make_interval(secs => g), now()
         from generate_series(1, ?) g`,
      [productCount],
    );
    const mine = `from products where sku like 'I2678P-%'`;
    await execute(`insert into sales_channel_products (sales_channel_id, product_id) select ?::uuid, id ${mine}`, [retail.id]);
    const [category] = await execute<{ id: string }>(
      `insert into categories (id, slug, name, sort_order, is_active, created_at, updated_at)
       values (gen_random_uuid(), ?, '{"en-US":"Perf"}'::jsonb, 0, true, now(), now()) returning id`,
      [CATEGORY],
    );
    await execute(
      `insert into product_categories (product_id, category_id) select id, ?::uuid ${mine} and substring(sku from 8)::int % 7 = 0`,
      [category!.id],
    );
    await execute(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [retail.id, category!.id]);
    await execute(
      `insert into price_list_matrix_entries (id, price_list_id, product_id, min_quantity, price_type, amount, created_at, updated_at)
       select gen_random_uuid(), ?, id, 1, 'fixed', (10 + random() * 990)::numeric(14,4), now(), now() ${mine}`,
      [await ensureBaseBookSql(h.em())],
    );
    await execute(
      `insert into product_review_rating_summaries
         (product_id, sales_channel_id, language, review_count, text_review_count, rating_sum, count_1, count_2, count_3, count_4, count_5, verified_count, unverified_storefront_count, updated_at)
       select r.id, c, l, r.n, r.n, r.n * 3 + r.five * 2, 0, 0, r.n - r.five, 0, r.five, r.n, 0, now()
         from (select id, n, floor(random() * (n + 1))::int as five
                 from (select id, 1 + floor(random() * 40)::int as n ${mine} and substring(sku from 8)::int % ${ratedEvery} = 0) s) r
        cross join unnest(array[?, ?]::uuid[]) c cross join unnest(array['pl-PL', 'en-US']) l`,
      [retail.id, vip.id],
    );
    if (process.env['PERF_POOL'] === 'shared') await execute(`update settings set global_value = '"shared"'::jsonb where code = 'product_reviews.channel_pool'`);
    await execute('analyze');
    const { handle } = (h.container as unknown as { resolve<T>(n: string): T }).resolve<{ handle: { pricingEngine: PricingService } }>('priceLists');
    // The first price-ordered request names the profile; the worker builds it.
    await page('sort=price');
    await handle.pricingEngine.priceSurface.rebuildStale();
    await execute('analyze');
  }, 30 * 60_000);

  afterAll(async () => {
    // eslint-disable-next-line no-console
    console.log(['', `Listing of ${productCount} products, a fifth rated; median / p95 of ${iterations} requests`, ...results].join('\n'));
    await teardownBackendServer(h);
  });

  async function page(query: string, cursor?: string | null) {
    const start = performance.now();
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products?limit=24&${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      headers: HEADERS,
    });
    const ms = performance.now() - start;
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    return { ms, body: res.json() as { data: Array<{ id: string; sku: string }>; pagination: { cursor: string | null } } };
  }

  async function measure(label: string, query: string, cursor?: string | null): Promise<number> {
    for (let i = 0; i < 5; i += 1) await page(query, cursor);
    const samples: number[] = [];
    for (let i = 0; i < iterations; i += 1) {
      const { ms, body } = await page(query, cursor);
      expect(body.data).toHaveLength(24);
      samples.push(ms);
    }
    results.push(`${label.padEnd(46)} ${quantile(samples, 0.5).toFixed(1)} / ${quantile(samples, 0.95).toFixed(1)} ms`);
    return quantile(samples, 0.5);
  }

  /** The rating cursor of the product at `position` of the rated ones. */
  async function ratedCursor(position: number): Promise<string> {
    const [row] = await execute<{ id: string; rating: string }>(
      `select p.id, s.score::text as rating from products p join (
         select product_id, (17500000 + 1000000 * sum(rating_sum)) / (5 + sum(review_count)) as score
           from product_review_rating_summaries group by 1) s on s.product_id = p.id
        order by s.score desc, p.id desc offset ? limit 1`,
      [position],
    );
    return Buffer.from(JSON.stringify({ rating: row!.rating, id: row!.id })).toString('base64url');
  }

  it('stays within reach of the price order, on the first page and the later ones', async () => {
    const price = await measure('price, first page', 'sort=price');
    const second = (await page('sort=price')).body.pagination.cursor;
    await measure('price, second page', 'sort=price', second);
    const inCategory = `filter%5Bcategory%5D=${CATEGORY}`;
    const priceInCategory = await measure('price, in a category', `sort=price&${inCategory}`);
    await measure('name, first page', 'sort=name');
    await measure('default order, first page', 'sort=-createdAt');

    const rated = Math.floor(productCount / ratedEvery);
    const ratings = [
      await measure('rating, first page', 'sort=-rating'),
      await measure('rating, second page', 'sort=-rating', (await page('sort=-rating')).body.pagination.cursor),
      await measure('rating, middle of the rated', 'sort=-rating', await ratedCursor(Math.floor(rated / 2))),
      await measure('rating, last rated and first unrated', 'sort=-rating', await ratedCursor(rated - 10)),
      await measure('rating, among the unrated', 'sort=-rating', (await page('sort=-rating', await ratedCursor(rated - 10))).body.pagination.cursor),
    ];
    const ratingInCategory = await measure('rating, in a category', `sort=-rating&${inCategory}`);
    await measure('price, with a price range', 'sort=price&minPrice=100&maxPrice=400');
    await measure('default order, with a price range', 'sort=-createdAt&minPrice=100&maxPrice=400');
    await measure('rating, with a price range', 'sort=-rating&minPrice=100&maxPrice=400');
    expect(Math.max(...ratings)).toBeLessThanOrEqual(price * factor);
    expect(ratingInCategory).toBeLessThanOrEqual(priceInCategory * factor);
  }, 30 * 60_000);
});
