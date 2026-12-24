import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, productListPageInfoSchema } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Category, Product } from '../../helpers/package-entities.js';
import { assignCategoriesToRestrictedChannels } from '../../helpers/category-channel-assignment.js';
import { tapStatements, type TappedStatement } from '../../helpers/statement-tap.js';

/**
 * `specs/221-numbered-pagination/` T011 — `page` on `GET /api/v1/catalog/products` (FR-040 –
 * FR-045, FR-052, SC-006): page N of the default ordering with `pageInfo`, a cursor that continues
 * after it, an empty answer past the end, the known-count short-circuit (a page starting at least
 * one full page beyond a cached count runs no product statement; nearer pages are read), the
 * refusals, the global limiter, the database whatever the search backend, and a request without
 * `page` exactly as before.
 */

const RETAIL = { 'x-sales-channel': 'pl_retail' };
const CATEGORY = 't221-page';
const GROWING = 't221-page-growing';
const UNCOUNTED = 't221-page-uncounted';
const PRODUCTS = 80;
const NEWEST = Date.parse('2032-04-01T00:00:00.000Z');

interface ListBody {
  data: Array<{ sku: string }>;
  pagination: { cursor: string | null; hasMore: boolean; limit: number };
  capabilities: unknown;
  pageInfo?: unknown;
}

describe('GET /api/v1/catalog/products?page=', () => {
  let h: BackendServerHandle;
  let retailId: string;
  const categoryIds = new Map<string, string>();

  async function addProducts(slug: string, count: number, sku: (i: number) => string, createdAt: (i: number) => number): Promise<void> {
    const em = h.em();
    const products = Array.from({ length: count }, (_, i) =>
      em.create(Product, {
        sku: sku(i),
        slug: sku(i).toLowerCase(),
        type: 'simple',
        status: 'active',
        name: `Spec 221 page ${sku(i)}`,
        description: 'Page fixture.',
        visibility: 'public',
        allowedOrganizationIds: [],
        attributeValues: {},
        createdAt: new Date(createdAt(i)),
      }),
    );
    await em.persist(products).flush();
    const conn = em.getConnection();
    for (const p of products) {
      await conn.execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [retailId, p.id]);
      await conn.execute(`insert into product_categories (product_id, category_id) values (?, ?)`, [
        p.id,
        categoryIds.get(slug)!,
      ]);
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer({ enableRateLimit: true });
    const em = h.em();
    retailId = (await em.findOne(SalesChannel, { code: 'pl_retail' }))!.id;
    for (const slug of [CATEGORY, GROWING, UNCOUNTED]) {
      const category = em.create(Category, { name: `Spec 221 ${slug}`, slug });
      await em.persist(category).flush();
      await assignCategoriesToRestrictedChannels(em, [category.id]);
      categoryIds.set(slug, category.id);
    }
    const pad = (i: number): string => String(i).padStart(3, '0');
    await addProducts(CATEGORY, PRODUCTS, (i) => `T221P-${pad(i)}`, (i) => NEWEST - i * 1000);
    await addProducts(GROWING, 48, (i) => `T221G-${pad(i)}`, (i) => NEWEST - i * 1000);
    await addProducts(UNCOUNTED, 30, (i) => `T221U-${pad(i)}`, (i) => NEWEST - i * 1000);
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function list(query: string): Promise<{ status: number; body: ListBody; headers: Record<string, unknown>; raw: string }> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products?${query}`, headers: RETAIL });
    return { status: res.statusCode, body: res.json() as ListBody, headers: res.headers, raw: res.body };
  }

  async function listTapped(query: string): Promise<{ body: ListBody; statements: TappedStatement[] }> {
    const statements: TappedStatement[] = [];
    const untap = tapStatements(h.em(), (s) => statements.push(s));
    try {
      const res = await list(query);
      expect(res.status, res.raw).toBe(200);
      return { body: res.body, statements };
    } finally {
      untap();
    }
  }

  const productStatements = (statements: TappedStatement[]): TappedStatement[] =>
    statements.filter((s) => /from "products"/.test(s.sql));
  const countStatements = (statements: TappedStatement[]): TappedStatement[] =>
    statements.filter((s) => /count\(\*\)/i.test(s.sql));
  const skus = (from: number, to: number): string[] =>
    Array.from({ length: to - from + 1 }, (_, i) => `T221P-${String(from - 1 + i).padStart(3, '0')}`);

  it('answers page 3 of 24 with pageInfo, hasMore and a cursor the cursor path continues from (FR-041)', async () => {
    const { status, body, raw } = await list(`filter%5Bcategory%5D=${CATEGORY}&page=3&limit=24`);
    expect(status, raw).toBe(200);
    expect(body.data.map((p) => p.sku)).toEqual(skus(49, 72));
    expect(productListPageInfoSchema.parse(body.pageInfo)).toEqual({ page: 3, pageSize: 24 });
    expect(body.pagination.hasMore).toBe(true);
    expect(body.pagination.limit).toBe(24);
    expect(body.pagination.cursor).not.toBeNull();

    const next = await list(
      `filter%5Bcategory%5D=${CATEGORY}&limit=24&cursor=${encodeURIComponent(body.pagination.cursor!)}`,
    );
    expect(next.status).toBe(200);
    expect(next.body.data.map((p) => p.sku)).toEqual(skus(73, 80));
    expect(next.body.pagination.hasMore).toBe(false);
  });

  it('answers the last page with hasMore false and no cursor', async () => {
    const { body } = await list(`filter%5Bcategory%5D=${CATEGORY}&page=4&limit=24`);
    expect(body.data.map((p) => p.sku)).toEqual(skus(73, 80));
    expect(body.pagination).toEqual({ cursor: null, hasMore: false, limit: 24 });
  });

  it('answers a page past the end 200 with no product (FR-043)', async () => {
    const { status, body } = await list(`filter%5Bcategory%5D=${CATEGORY}&page=9&limit=24`);
    expect(status).toBe(200);
    expect(body.data).toEqual([]);
    expect(body.pagination).toEqual({ cursor: null, hasMore: false, limit: 24 });
    expect(body.pageInfo).toEqual({ page: 9, pageSize: 24 });
  });

  it('answers a page one full page beyond a cached count without a product statement (FR-043)', async () => {
    const count = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/product-count?filter%5Bcategory%5D=${CATEGORY}`,
      headers: RETAIL,
    });
    expect(count.json()).toEqual({ totalItems: PRODUCTS });

    // 80 products, 24 a page: page 5 starts at 96, under 80 + 24, so it is read (and empty) ...
    const near = await listTapped(`filter%5Bcategory%5D=${CATEGORY}&page=5&limit=24`);
    expect(near.body.data).toEqual([]);
    expect(productStatements(near.statements).length).toBeGreaterThan(0);

    // ... and page 6 starts at 120 >= 80 + 24, so it is answered from the count alone.
    const beyond = await listTapped(`filter%5Bcategory%5D=${CATEGORY}&page=6&limit=24`);
    expect(beyond.body.data).toEqual([]);
    expect(beyond.body.pagination).toEqual({ cursor: null, hasMore: false, limit: 24 });
    expect(productStatements(beyond.statements)).toEqual([]);
    expect(countStatements(beyond.statements)).toEqual([]);
  });

  it('reads the new last page of a listing that grew by one since its count was cached, and not the page after', async () => {
    const count = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/product-count?filter%5Bcategory%5D=${GROWING}`,
      headers: RETAIL,
    });
    expect(count.json()).toEqual({ totalItems: 48 });
    // The 49th product, oldest of all, so it is the one position 49 holds.
    await addProducts(GROWING, 1, () => 'T221G-NEW', () => NEWEST - 1_000_000);

    const third = await listTapped(`filter%5Bcategory%5D=${GROWING}&page=3&limit=24`);
    expect(third.body.data.map((p) => p.sku)).toEqual(['T221G-NEW']);
    expect(productStatements(third.statements).length).toBeGreaterThan(0);

    const fourth = await listTapped(`filter%5Bcategory%5D=${GROWING}&page=4&limit=24`);
    expect(fourth.body.data).toEqual([]);
    expect(productStatements(fourth.statements)).toEqual([]);
  });

  it('reads a page when no count is cached, and takes no count (FR-043)', async () => {
    const far = await listTapped(`filter%5Bcategory%5D=${UNCOUNTED}&page=20&limit=24`);
    expect(far.body.data).toEqual([]);
    expect(productStatements(far.statements).some((s) => /\boffset\b/i.test(s.sql))).toBe(true);
    expect(countStatements(far.statements)).toEqual([]);
  });

  it.each([
    ['0', 'page=0'],
    ['-1', 'page=-1'],
    ['1.5', 'page=1.5'],
    ['25001', 'page=25001'],
    ['a non-number', 'page=abc'],
    ['empty', 'page='],
    ['repeated', 'page=2&page=3'],
  ])('refuses a page that is %s, naming page (FR-042)', async (_label, query) => {
    const { status, body } = await list(query);
    expect(status).toBe(400);
    const error = (body as unknown as { error: { code: string; details: unknown } }).error;
    expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path: 'page', issue: 'must be an integer between 1 and 25000' }]);
  });

  it.each([
    ['cursor', 'page=2&cursor=abc', 'cannot be combined with cursor'],
    ['q', 'page=2&q=drill', 'cannot be combined with q'],
    ['ids', 'page=2&ids=00000000-0000-4000-8000-000000000001', 'cannot be combined with ids'],
    ['changedSince', 'page=2&changedSince=2030-01-01T00:00:00.000Z', 'cannot be combined with changedSince'],
    ['sort=name', 'page=2&sort=name', 'is available with the default ordering only'],
    ['sort=-price', 'page=2&sort=-price', 'is available with the default ordering only'],
    ['minPrice', 'page=2&minPrice=1', 'is available with the default ordering only'],
    ['maxPrice', 'page=2&maxPrice=100', 'is available with the default ordering only'],
  ])('refuses page beside %s, naming page (FR-042)', async (_label, query, issue) => {
    const { status, body } = await list(query);
    expect(status).toBe(400);
    const error = (body as unknown as { error: { code: string; details: unknown } }).error;
    expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path: 'page', issue }]);
  });

  it.each([['97'], ['200'], ['300']])('refuses limit=%s beside page, naming limit (FR-042)', async (limit) => {
    const { status, body } = await list(`page=2&limit=${limit}`);
    expect(status).toBe(400);
    const error = (body as unknown as { error: { code: string; details: unknown } }).error;
    expect(error.code).toBe(ERROR_CODES.VALIDATION_FAILED);
    expect(error.details).toEqual([{ path: 'limit', issue: 'must be at most 96 with page' }]);
  });

  it('accepts page with the default orderings and limit 96', async () => {
    for (const query of ['page=1&sort=-createdAt', 'page=1&sort=relevance', 'page=1&limit=96']) {
      expect((await list(`filter%5Bcategory%5D=${CATEGORY}&${query}`)).status, query).toBe(200);
    }
  });

  it("carries the global limiter's x-ratelimit-limit header (FR-052)", async () => {
    const { headers } = await list(`filter%5Bcategory%5D=${CATEGORY}&page=2&limit=24`);
    expect(headers['x-ratelimit-limit']).toBeDefined();
  });

  it('counts a fractional limit in whole products', async () => {
    const res = await h.app.inject({
      url: `/api/v1/catalog/products?page=2&limit=24.9&filter[category]=${CATEGORY}`,
      headers: RETAIL,
    });
    expect(res.statusCode).toBe(200);
    expect(productListPageInfoSchema.parse(res.json<ListBody>().pageInfo)).toEqual({ page: 2, pageSize: 24 });
    expect(res.json<ListBody>().data).toHaveLength(24);
  });

  it('reads pages from the database when the search backend answers every listing (FR-044)', async () => {
    const previous = process.env['CATALOG_SEARCH_BACKEND'];
    process.env['CATALOG_SEARCH_BACKEND'] = 'meilisearch';
    try {
      const { status, headers, body } = await list(`filter%5Bcategory%5D=${CATEGORY}&page=2&limit=24`);
      expect(status).toBe(200);
      expect(headers['x-search-backend']).toBe('postgres');
      expect(body.data.map((p) => p.sku)).toEqual(skus(25, 48));
    } finally {
      if (previous === undefined) delete process.env['CATALOG_SEARCH_BACKEND'];
      else process.env['CATALOG_SEARCH_BACKEND'] = previous;
    }
  });

  it('answers a request without page exactly as before (SC-006)', async () => {
    const { status, body } = await list(`filter%5Bcategory%5D=${CATEGORY}&limit=24`);
    expect(status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(['capabilities', 'data', 'pagination']);
    expect(body.data.map((p) => p.sku)).toEqual(skus(1, 24));
    // A limit above 96 is still accepted without page, and capped at 200 as before.
    const wide = await list(`filter%5Bcategory%5D=${CATEGORY}&limit=300`);
    expect(wide.status).toBe(200);
    expect(wide.body.pagination.limit).toBe(200);
  });
});
