import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Category, Product } from '../../helpers/package-entities.js';
import { assignCategoriesToRestrictedChannels } from '../../helpers/category-channel-assignment.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedOtherTestOrganization } from '../../helpers/seed-organizations.js';

/**
 * `specs/221-numbered-pagination/` T012 — numbered pages over a real listing (FR-010, FR-013,
 * FR-050): pages 1 … 5 of 24 on a 100-product category hold positions 1 – 24, 25 – 48, … of the
 * default ordering and equal the cursor walk; `sort=-createdAt` and no `sort` give the same pages;
 * a product allow-listed to organisation A is on A's pages and on nobody else's; and a page read
 * that reaches the 5 s statement time limit fails the request.
 */

const RETAIL = { 'x-sales-channel': 'pl_retail' };
const SIGNED_IN = { b2b_session: 'stub-customer-session' };
const SIGNED_IN_OTHER_ORG = { b2b_session: 'stub-customer-session-other-org' };
const CATEGORY = 't221-positions';
const SLOW_CATEGORY = 't221-positions-slow';
const PRODUCTS = 100;
/** The position, 0-based, of the product allow-listed to organisation A. */
const ALLOW_LISTED_AT = 30;
const NEWEST = Date.parse('2032-05-01T00:00:00.000Z');
const sku = (i: number): string => `T221I-${String(i).padStart(3, '0')}`;

interface ListBody {
  data: Array<{ sku: string }>;
  pagination: { cursor: string | null; hasMore: boolean; limit: number };
}

describe('GET /api/v1/catalog/products?page= — positions, audience and the time limit', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestOrganization(h.em());
    const em = h.em();
    const retailId = (await em.findOne(SalesChannel, { code: 'pl_retail' }))!.id;
    const categories = [CATEGORY, SLOW_CATEGORY].map((slug) => em.create(Category, { name: `Spec 221 ${slug}`, slug }));
    await em.persist(categories).flush();
    await assignCategoriesToRestrictedChannels(em, categories.map((category) => category.id));

    const products = Array.from({ length: PRODUCTS }, (_, i) =>
      em.create(Product, {
        sku: sku(i),
        slug: sku(i).toLowerCase(),
        type: 'simple',
        status: 'active',
        name: `Spec 221 positions ${i}`,
        description: 'Positions fixture.',
        visibility: i === ALLOW_LISTED_AT ? 'organization_restricted' : 'public',
        allowedOrganizationIds: i === ALLOW_LISTED_AT ? [TEST_ORGANIZATION_ID] : [],
        attributeValues: {},
        createdAt: new Date(NEWEST - i * 1000),
      }),
    );
    await em.persist(products).flush();
    const conn = em.getConnection();
    for (const p of products) {
      await conn.execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [retailId, p.id]);
      for (const c of categories) {
        await conn.execute(`insert into product_categories (product_id, category_id) values (?, ?)`, [p.id, c.id]);
      }
    }
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function list(query: string, cookies?: Record<string, string>): Promise<ListBody> {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products?${query}`,
      headers: RETAIL,
      ...(cookies ? { cookies } : {}),
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as ListBody;
  }

  async function pages(sort: string, cookies?: Record<string, string>): Promise<string[][]> {
    const out: string[][] = [];
    for (let page = 1; page <= 5; page++) {
      const body = await list(`filter%5Bcategory%5D=${CATEGORY}&limit=24&page=${page}${sort}`, cookies);
      out.push(body.data.map((p) => p.sku));
    }
    return out;
  }

  async function cursorWalk(cookies?: Record<string, string>): Promise<string[][]> {
    const out: string[][] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const body = await list(
        `filter%5Bcategory%5D=${CATEGORY}&limit=24` + (cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`),
        cookies,
      );
      out.push(body.data.map((p) => p.sku));
      if (!body.pagination.hasMore) return out;
      cursor = body.pagination.cursor;
    }
    throw new Error('the cursor walk did not end');
  }

  /** The listing as `audience` sees it, in the default ordering, cut into pages of 24. */
  function expected(withAllowListed: boolean): string[][] {
    const visible = Array.from({ length: PRODUCTS }, (_, i) => i)
      .filter((i) => withAllowListed || i !== ALLOW_LISTED_AT)
      .map(sku);
    return Array.from({ length: 5 }, (_, n) => visible.slice(n * 24, n * 24 + 24));
  }

  it('cuts pages 1 … 5 at positions (N − 1) × 24 + 1 … N × 24 and equals the cursor walk (FR-010)', async () => {
    const numbered = await pages('');
    expect(numbered).toEqual(expected(false));
    expect(numbered).toEqual(await cursorWalk());
  });

  it('gives the same pages for sort=-createdAt, sort=relevance and no sort', async () => {
    const none = await pages('');
    expect(await pages('&sort=-createdAt')).toEqual(none);
    expect(await pages('&sort=relevance')).toEqual(none);
  });

  it("puts a product allow-listed to organisation A on A's pages and on nobody else's (FR-013)", async () => {
    const mine = await pages('', SIGNED_IN);
    expect(mine).toEqual(expected(true));
    expect(mine).toEqual(await cursorWalk(SIGNED_IN));
    expect(mine.flat()).toContain(sku(ALLOW_LISTED_AT));
    expect((await pages('', SIGNED_IN_OTHER_ORG)).flat()).not.toContain(sku(ALLOW_LISTED_AT));
    expect((await pages('')).flat()).not.toContain(sku(ALLOW_LISTED_AT));
  });

  it('fails the request when the page statement reaches its 5 s time limit (FR-050)', async () => {
    // The page waits behind a lock on a table its statement reads; `statement_timeout` counts the
    // wait, so the statement is cancelled at 5 s exactly as a slow plan would be.
    const blocker = new Client({ connectionString: process.env['DATABASE_URL'] });
    await blocker.connect();
    try {
      await blocker.query('begin');
      await blocker.query('lock table product_channel_language_scopes in access exclusive mode');
      const started = Date.now();
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/products?filter%5Bcategory%5D=${SLOW_CATEGORY}&limit=24&page=2`,
        headers: RETAIL,
      });
      expect(res.statusCode).toBe(503);
      expect((res.json() as { error: { code: string } }).error.code).toBe('CATALOG_LISTING_TIMED_OUT');
      expect(res.headers).toMatchObject({ 'retry-after': '10', 'cache-control': 'private, no-store' });
      expect(Date.now() - started).toBeGreaterThanOrEqual(4_500);
      expect(Date.now() - started).toBeLessThan(15_000);
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      await blocker.end();
    }
    // The bound is the page read's: the same page answers once nothing holds it up.
    expect((await list(`filter%5Bcategory%5D=${SLOW_CATEGORY}&limit=24&page=2`)).data).toHaveLength(24);
  }, 30_000);
});
