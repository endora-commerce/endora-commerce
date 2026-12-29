import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PRODUCT_REVIEWS_SETTING_CODES as CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { seedPriceBookSql } from '../../helpers/price-book-sql.js';
import {
  PR_CHANNEL_A,
  PR_CHANNEL_B,
  channelIdOf,
  clearProductReviews,
  readRows,
  resetReviewSettings,
  setReviewSetting,
} from '../../helpers/seed-product-reviews.js';

/**
 * Issue #2678 — a listing ordered by rating: best score first, products without a rating after all
 * the rated ones in the default order, and the same order whatever the page size. What a buyer may
 * see is decided as under every other order, and where the shop shows no ratings the listing is the
 * default one, not an error.
 */

const MODULE_ID = 'product_reviews';
const RUN = randomUUID().slice(0, 6).toUpperCase();
const SKU = `RATE${RUN}`;

interface Rating {
  n: number;
  sum: number;
  channel?: string;
  language?: string;
}

/** Newest first, so the default order is the order of these lines. */
const GRID: Array<{ name: string; ratings?: Rating[]; hidden?: 'archived' | 'inactive' | 'elsewhere' | 'restricted'; price?: number }> = [
  { name: 'none-new', price: 10 },
  { name: 'one-five', ratings: [{ n: 1, sum: 5 }], price: 20 },
  { name: 'fifty-good', ratings: [{ n: 50, sum: 240 }], price: 30 },
  { name: 'one-star', ratings: [{ n: 9, sum: 9 }], price: 40 },
  { name: 'twin-a', ratings: [{ n: 4, sum: 16 }], price: 50 },
  { name: 'twin-b', ratings: [{ n: 4, sum: 16 }], price: 60 },
  { name: 'twin-c', ratings: [{ n: 4, sum: 16 }] },
  { name: 'elsewhere-rated', ratings: [{ n: 80, sum: 400, channel: PR_CHANNEL_B }], price: 70 },
  { name: 'english-rated', ratings: [{ n: 60, sum: 299, language: 'en-US' }], price: 80 },
  { name: 'archived', ratings: [{ n: 90, sum: 450 }], hidden: 'archived' },
  { name: 'inactive', ratings: [{ n: 90, sum: 450 }], hidden: 'inactive' },
  { name: 'elsewhere', ratings: [{ n: 90, sum: 450 }], hidden: 'elsewhere' },
  { name: 'restricted', ratings: [{ n: 90, sum: 450 }], hidden: 'restricted' },
  { name: 'none-old', price: 90 },
];

describe('#2678 — a listing ordered by rating [integration]', () => {
  let h: BackendServerHandle;
  const ids = new Map<string, string>();
  const nameOf = new Map<string, string>();
  const CATEGORY = `rate-${RUN.toLowerCase()}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    await clearProductReviews(h);
    const a = await channelIdOf(h, PR_CHANNEL_A);
    const b = await channelIdOf(h, PR_CHANNEL_B);
    const [category] = await readRows<{ id: string }>(
      h,
      `insert into categories (id, slug, name, sort_order, is_active, created_at, updated_at)
       values (gen_random_uuid(), ?, '{"en-US":"Rated"}'::jsonb, 0, true, now(), now()) returning id`,
      [CATEGORY],
    );
    await readRows(h, `insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?) returning category_id`, [a, category!.id]);
    for (const [i, product] of GRID.entries()) {
      const id = randomUUID();
      ids.set(product.name, id);
      nameOf.set(id, product.name);
      await readRows(
        h,
        `insert into products (id, sku, slug, type, status, name, visibility, allowed_organization_ids, attribute_values, archived_at, created_at, updated_at)
         values (?, ?, ?, 'simple', ?, ?, ?, '[]'::jsonb, '{}'::jsonb, ?, ?, now()) returning id`,
        [
          id, `${SKU}-${i}`, `${SKU.toLowerCase()}-${i}`, product.hidden === 'inactive' ? 'inactive' : 'active', `${SKU} ${product.name}`,
          product.hidden === 'restricted' ? 'organization_restricted' : 'public',
          product.hidden === 'archived' ? new Date() : null, new Date(Date.UTC(2030, 0, 40 - i)),
        ],
      );
      await readRows(h, `insert into sales_channel_products (sales_channel_id, product_id) values (?, ?) returning product_id`, [
        product.hidden === 'elsewhere' ? b : a,
        id,
      ]);
      // Half of them: a category page holds rated and unrated ones.
      if (i % 2 === 0) {
        await readRows(h, `insert into product_categories (product_id, category_id) values (?, ?) returning product_id`, [id, category!.id]);
      }
      for (const rating of product.ratings ?? []) {
        await readRows(
          h,
          `insert into product_review_rating_summaries
             (product_id, sales_channel_id, language, review_count, text_review_count, rating_sum, count_1, count_2, count_3, count_4, count_5, verified_count, unverified_storefront_count, updated_at)
           values (?, ?, ?, ?, 0, ?, 0, 0, 0, 0, ?, 0, 0, now()) returning product_id`,
          [id, rating.channel === PR_CHANNEL_B ? b : a, rating.language ?? 'pl-PL', rating.n, rating.sum, rating.n],
        );
      }
    }
    await seedPriceBookSql(h.em(), {
      id: randomUUID(),
      name: `Rating order ${RUN}`,
      audience: 'everyone',
      channelIds: [a],
      rows: GRID.filter((p) => p.price !== undefined).map((p) => ({ productId: ids.get(p.name)!, fixed: `${p.price}.00` })),
    });
  }, 120_000);

  afterEach(async () => {
    await resetReviewSettings(h);
  });

  afterAll(async () => {
    if (h) await clearProductReviews(h);
    await teardownBackendServer(h);
  });

  async function request(query: string, channel = PR_CHANNEL_A) {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products?${query}`,
      headers: { 'x-sales-channel': channel, 'accept-language': 'pl-PL' },
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as {
      data: Array<{ id: string }>;
      pagination: { cursor: string | null; hasMore: boolean };
      capabilities?: { ratingOrdering?: boolean };
    };
  }

  /** This file's products as the whole listing shows them, read `limit` at a time. */
  async function walk(query: string, limit: number): Promise<string[]> {
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 200; page += 1) {
      const body = await request(`${query}&limit=${limit}${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...body.data.map((p) => p.id));
      cursor = body.pagination.cursor;
      if (!body.pagination.hasMore || cursor === null) {
        expect(new Set(seen).size, 'a product twice').toBe(seen.length);
        return seen.flatMap((id) => nameOf.get(id) ?? []);
      }
    }
    throw new Error('the walk does not end');
  }

  const twins = () => ['twin-a', 'twin-b', 'twin-c'].sort((x, y) => (ids.get(x)! < ids.get(y)! ? 1 : -1));
  const LAST = ['none-new', 'elsewhere-rated', 'none-old'];
  // 4.90, 4.68; three of 3.72 after the 3.75 of one review of five stars; 1.89 last of the rated.
  const expected = () => ['english-rated', 'fifty-good', 'one-five', ...twins(), 'one-star', ...LAST];

  it.each([1, 2, 3, 100])('best first, the unrated last and newest first, %i a page', async (limit) => {
    expect(await walk('sort=-rating', limit)).toEqual(expected());
  });

  it.each([1, 100])('the same order in a category, under a search and a price range, %i a page', async (limit) => {
    const inCategory = new Set(GRID.filter((_, i) => i % 2 === 0).map((p) => p.name));
    expect(await walk(`sort=-rating&filter%5Bcategory%5D=${CATEGORY}`, limit)).toEqual(expected().filter((n) => inCategory.has(n)));
    expect(await walk(`sort=-rating&q=${SKU}`, limit)).toEqual(expected());
    const priced = new Set(GRID.filter((p) => (p.price ?? 0) >= 20 && p.price! <= 80).map((p) => p.name));
    expect(await walk('sort=-rating&minPrice=20&maxPrice=80', limit)).toEqual(expected().filter((n) => priced.has(n)));
  });

  it('counts the reviews of the channels that share theirs', async () => {
    await setReviewSetting(h, CODES.CHANNEL_POOL, 'shared');
    expect((await walk('sort=-rating', 100))[0]).toBe('elsewhere-rated');
  });

  it('counts the page’s language alone where the channel shows only that', async () => {
    await setReviewSetting(h, CODES.LANGUAGE_DISPLAY, 'page_language');
    const order = await walk('sort=-rating', 100);
    expect(order[0]).toBe('fifty-good');
    expect(order.slice(-4)).toEqual(['none-new', 'elsewhere-rated', 'english-rated', 'none-old']);
  });

  const DEFAULT = GRID.filter((p) => p.hidden === undefined).map((p) => p.name);

  it.each([CODES.CHANNEL_ENABLED, CODES.LISTING_STARS])('with %s off: the default order, and no rating order offered', async (code) => {
    expect((await request('limit=1')).capabilities?.ratingOrdering).toBe(true);
    await setReviewSetting(h, code, false, [PR_CHANNEL_A]);
    expect((await request('sort=-rating&limit=1')).capabilities?.ratingOrdering).toBe(false);
    expect((await request('limit=1', PR_CHANNEL_B)).capabilities?.ratingOrdering).toBe(true);
    expect(await walk('sort=-rating', 3)).toEqual(DEFAULT);
  });

  it.each(['deactivated', 'platform-unavailable'] as const)('with product reviews %s: the default order, and a kept cursor is no error', async (axis) => {
    const { cursor } = (await request('sort=-rating&limit=2')).pagination;
    await withModuleOff(MODULE_ID, axis, async () => {
      expect((await request('sort=-rating&limit=1')).capabilities?.ratingOrdering).toBe(false);
      expect(await walk('sort=-rating', 3)).toEqual(DEFAULT);
      expect((await request(`sort=-rating&limit=2&cursor=${encodeURIComponent(cursor!)}`)).data).toHaveLength(2);
    });
    expect(await walk('sort=-rating', 100)).toEqual(expected());
  });

  it('refuses the ascending order as it refuses any unknown one', async () => {
    const rating = await h.app.inject({ method: 'GET', url: '/api/v1/catalog/products?sort=rating', headers: { 'x-sales-channel': PR_CHANNEL_A } });
    const unknown = await h.app.inject({ method: 'GET', url: '/api/v1/catalog/products?sort=nonsense', headers: { 'x-sales-channel': PR_CHANNEL_A } });
    expect(rating.statusCode).toBe(unknown.statusCode);
  });
});
