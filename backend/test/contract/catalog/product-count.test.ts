import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from 'pg';
import { ERROR_CODES, productCountResponseSchema } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Category, Product } from '../../helpers/package-entities.js';
import { assignCategoriesToRestrictedChannels } from '../../helpers/category-channel-assignment.js';

/**
 * `specs/221-numbered-pagination/` T022 — `GET /api/v1/catalog/product-count` (FR-046, FR-050,
 * FR-052): the number of products the listing holds for the caller, narrowed by the listing's own
 * category and attribute filters, refused where the listing refuses, `null` when the count does not
 * finish inside its time limit, and under the platform's global limiter.
 */

const RETAIL = { 'x-sales-channel': 'pl_retail' };
const CATEGORY = 't221-count';
const SLOW_CATEGORY = 't221-count-slow';
const PRODUCTS = 30;
const NEWEST = Date.parse('2032-02-01T00:00:00.000Z');

const isSteel = (i: number): boolean => i % 3 === 0;

describe('GET /api/v1/catalog/product-count', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer({ enableRateLimit: true });
    const em = h.em();
    const retail = await em.findOne(SalesChannel, { code: 'pl_retail' });
    expect(retail, 'the harness seeds pl_retail').not.toBeNull();

    const categories = [CATEGORY, SLOW_CATEGORY].map((slug) =>
      em.create(Category, { name: `Spec 221 ${slug}`, slug }),
    );
    await em.persist(categories).flush();
    await assignCategoriesToRestrictedChannels(em, categories.map((category) => category.id));

    const products = Array.from({ length: PRODUCTS }, (_, i) =>
      em.create(Product, {
        sku: `T221C-${String(i).padStart(3, '0')}`,
        slug: `t221c-${String(i).padStart(3, '0')}`,
        type: 'simple',
        status: 'active',
        name: `Spec 221 count ${i}`,
        description: 'Count fixture.',
        visibility: 'public',
        allowedOrganizationIds: [],
        attributeValues: { material: isSteel(i) ? 'steel' : 'plastic' },
        createdAt: new Date(NEWEST - i * 1000),
      }),
    );
    await em.persist(products).flush();

    const conn = em.getConnection();
    for (const p of products) {
      await conn.execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [
        retail!.id,
        p.id,
      ]);
      for (const c of categories) {
        await conn.execute(`insert into product_categories (product_id, category_id) values (?, ?)`, [p.id, c.id]);
      }
    }
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function listed(query: string): Promise<number> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products?limit=200&${query}`, headers: RETAIL });
    expect(res.statusCode, query).toBe(200);
    const body = res.json() as { data: unknown[]; pagination: { hasMore: boolean } };
    expect(body.pagination.hasMore, 'the fixture fits one listing page').toBe(false);
    return body.data.length;
  }

  async function counted(query: string): Promise<{ status: number; totalItems: number | null; headers: Record<string, unknown> }> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/product-count?${query}`, headers: RETAIL });
    const body = res.json() as unknown;
    if (res.statusCode !== 200) return { status: res.statusCode, totalItems: null, headers: res.headers };
    return { status: 200, totalItems: productCountResponseSchema.parse(body).totalItems, headers: res.headers };
  }

  it("answers the listing's own number of products for a category", async () => {
    const query = `filter%5Bcategory%5D=${CATEGORY}`;
    const answer = await counted(query);
    expect(answer.status).toBe(200);
    expect(answer.totalItems).toBe(PRODUCTS);
    expect(answer.totalItems).toBe(await listed(query));
  });

  it('is narrowed by the attribute filters the listing is', async () => {
    const query = `filter%5Bcategory%5D=${CATEGORY}&filter%5Battr.material%5D=steel`;
    const answer = await counted(query);
    expect(answer.totalItems).toBe(Array.from({ length: PRODUCTS }, (_, i) => i).filter(isSteel).length);
    expect(answer.totalItems).toBe(await listed(query));
  });

  it('answers 0 for a category that names nothing', async () => {
    expect((await counted('filter%5Bcategory%5D=t221-no-such-category')).totalItems).toBe(0);
  });

  it('refuses an attribute that is not filterable as the listing refuses it', async () => {
    const query = `filter%5Bcategory%5D=${CATEGORY}&filter%5Battr.internal_sku_notes%5D=x`;
    const count = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/product-count?${query}`, headers: RETAIL });
    const list = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products?${query}`, headers: RETAIL });
    expect(count.statusCode).toBe(400);
    expect(list.statusCode).toBe(400);
    const code = (r: typeof count): unknown => (r.json() as { error: { code: string } }).error.code;
    expect(code(count)).toBe(ERROR_CODES.FILTER_NOT_ALLOWED);
    expect(code(count)).toBe(code(list));
  });

  it("carries the global limiter's x-ratelimit-limit header (FR-052)", async () => {
    const answer = await counted(`filter%5Bcategory%5D=${CATEGORY}`);
    expect(answer.headers['x-ratelimit-limit']).toBeDefined();
  });

  it('answers null when the count reaches its 5 s limit, and remembers that for a minute (FR-050, FR-051)', async () => {
    // The count waits behind a lock on a table its statement reads; `statement_timeout` counts the
    // wait, so the statement is cancelled at 5 s exactly as a slow plan would be.
    const blocker = new Client({ connectionString: process.env['DATABASE_URL'] });
    await blocker.connect();
    try {
      await blocker.query('begin');
      await blocker.query('lock table product_channel_language_scopes in access exclusive mode');
      const started = Date.now();
      const answer = await counted(`filter%5Bcategory%5D=${SLOW_CATEGORY}`);
      expect(answer.status).toBe(200);
      expect(answer.totalItems).toBeNull();
      expect(Date.now() - started).toBeGreaterThanOrEqual(4_500);
    } finally {
      await blocker.query('rollback').catch(() => undefined);
      await blocker.end();
    }
    // The lock is gone, but the listing is remembered as unknown: no second 5 s attempt.
    const started = Date.now();
    expect((await counted(`filter%5Bcategory%5D=${SLOW_CATEGORY}`)).totalItems).toBeNull();
    expect(Date.now() - started).toBeLessThan(4_500);
  }, 30_000);
});
