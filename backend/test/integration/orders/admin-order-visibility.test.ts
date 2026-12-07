import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID, SEED_PRODUCT_103_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, tier, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { ADMIN, settleFlags } from '../product_visibility_rules/fixtures.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const CODE = 'PRODUCT_NOT_IN_VISIBILITY_CATEGORY';

/**
 * Spec 202 T080 (FR-037, FR-039, US1-9, US1-13, US1-14, US1-20, RQ-2 C, TM-15; research R-23
 * decision 3) — an administrator restricted to a visibility category cannot put a product or
 * variant outside it on an order: admin create, preview, reorder and clone-to-quote answer
 * `422 PRODUCT_NOT_IN_VISIBILITY_CATEGORY` with `details = [{ path: 'items.<i>' }]` and nothing
 * else, and nothing is written. The storefront reorder and clone, an unrestricted administrator
 * and the API-key order intake are unchanged.
 *
 * The category is "EUR > 0" while every order is placed in PLN, so a product outside it is still
 * orderable: `101`, `103` and the configurable product's red variant carry an EUR base price,
 * `102` and the blue variant none.
 */
describe('admin order lines — refused outside the caller’s visibility category (spec 202, T080)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let channelId: string;
  let restricted: VisibilityLinesFixture['restricted'];
  let cfg: VisibilityLinesFixture['cfg'];
  let categoryName = '';
  let token = '';

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const completeActiveBaskets = () =>
    sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);

  /** Everything a refused request must leave as it was. */
  const fingerprint = async () => ({
    orders: (await sql<{ n: number }>(`select count(*)::int as n from "orders" where "organization_id" = ?`, [TEST_ORGANIZATION_ID]))[0]!.n,
    carts: await sql(
      `select c."id", c."status", c."updated_at", coalesce(json_agg(json_build_object('p', i."product_id", 'v', i."variant_id", 'q', i."quantity") order by i."id")
              filter (where i."id" is not null), '[]') as "items"
         from "carts" c left join "cart_items" i on i."cart_id" = c."id"
        where c."customer_account_id" = ? group by c."id" order by c."id"`,
      [TEST_CUSTOMER_ID],
    ),
    addresses: (await sql<{ n: number }>(`select count(*)::int as n from "addresses" where "organization_id" = ?`, [TEST_ORGANIZATION_ID]))[0]!.n,
    quotes: (await sql<{ n: number }>(`select count(*)::int as n from "quote_requests" where "organization_id" = ?`, [TEST_ORGANIZATION_ID]))[0]!.n,
  });

  const orderBody = (items: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) => ({
    customerAccountId: TEST_CUSTOMER_ID,
    salesChannelId: channelId,
    items,
    deliveryMethodId: SEED_DELIVERY_METHOD_ID,
    paymentMethodId: SEED_PAYMENT_METHOD_ID,
    deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
    billingAddressId: SEED_ADDRESS_BILLING_ID,
    ...extra,
  });
  const inject = async (method: 'GET' | 'POST', url: string, cookies: Record<string, string>, payload?: unknown) => {
    const res = await h.app.inject({ method, url, cookies, ...(payload !== undefined ? { payload: payload as never } : {}) });
    return { status: res.statusCode, body: res.body ? res.json() : null, raw: res.body };
  };
  const create = (cookies: Record<string, string>, items: Array<Record<string, unknown>>, extra: Record<string, unknown> = {}) =>
    inject('POST', '/api/v1/admin/orders', cookies, orderBody(items, extra));
  const preview = (cookies: Record<string, string>, items: Array<Record<string, unknown>>) =>
    inject('POST', '/api/v1/admin/orders/preview', cookies, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channelId, items });

  /** The refusal, exactly: the code, and `details` naming the paths and nothing else (TM-15). */
  const expectRefused = (res: { status: number; body: any; raw: string }, paths: string[]) => { // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it
    expect(res.status, res.raw).toBe(422);
    expect(res.body.error.code).toBe(CODE);
    expect(res.body.error.details).toEqual(paths.map((path) => ({ path })));
    // No category, price, flag or product in the answer.
    expect(res.raw).not.toContain(categoryName);
    expect(res.raw).not.toMatch(/noFixedPrice|EUR|unitPrice/);
  };

  /** An order placed by the platform administrator, and its lines in display order. */
  const placeAsAdmin = async (items: Array<Record<string, unknown>>): Promise<{ id: string; lines: Array<{ productId: string; variantId: string | null }> }> => {
    const placed = await create(ADMIN, items);
    expect(placed.status, placed.raw).toBe(201);
    const id = placed.body.data.id as string;
    await completeActiveBaskets();
    const read = await inject('GET', `/api/v1/admin/orders/${id}`, ADMIN);
    expect(read.status, read.raw).toBe(200);
    const lines = (read.body.data.items as Array<{ productId: string; variantId?: string | null }>).map((line) => ({
      productId: line.productId,
      variantId: line.variantId ?? null,
    }));
    return { id, lines };
  };
  /** The `items.<i>` of the lines outside the category, by the order's own display order. */
  const hiddenPaths = (lines: Array<{ productId: string; variantId: string | null }>) =>
    lines.flatMap((line, i) => (line.productId === SEED_PRODUCT_102_ID || line.variantId === cfg.blue ? [`items.${i}`] : []));

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    ({ channelId, restricted, cfg, categoryName } = fx);

    const minted = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      cookies: ADMIN,
      payload: {
        name: `Visibility intake ${randomUUID().slice(0, 8)}`,
        scopes: ['orders:read', 'orders:write'],
        binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: channelId, customerAccountId: TEST_CUSTOMER_ID },
      },
    });
    expect(minted.statusCode, minted.body).toBe(201);
    token = (minted.json() as { data: { bearerToken: string } }).data.bearerToken;
  }, 5 * 60_000);

  beforeEach(async () => {
    await completeActiveBaskets();
  });

  afterAll(async () => {
    if (!h) return;
    await completeActiveBaskets();
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  describe('admin create (FR-037)', () => {
    it('refuses the out-of-category product and variant with their body indexes, and writes nothing', async () => {
      const before = await fingerprint();
      const res = await create(
        restricted.cookies,
        [
          { productId: SEED_PRODUCT_101_ID, quantity: 1 },
          { productId: SEED_PRODUCT_102_ID, quantity: 1 },
          { productId: cfg.id, variantId: cfg.red, quantity: 1 },
          { productId: cfg.id, variantId: cfg.blue, quantity: 1 },
        ],
        // An inline address would be written before placement: it must not be.
        {
          deliveryAddressId: undefined,
          deliveryAddress: { recipientName: 'Visibility', street: 'Test 1', city: 'Warsaw', postalCode: '00-001', country: 'PL', saveToAddressBook: true },
        },
      );
      expectRefused(res, ['items.1', 'items.3']);
      expect(await fingerprint()).toEqual(before);
    });

    it('an id sent in upper case is the same product (US1-9)', async () => {
      // The seeded ids hold no hex letter, so upper-casing them changes nothing: the configurable
      // product's random ids do change, and the guard below says so.
      const productId = cfg.id.toUpperCase();
      const blue = cfg.blue.toUpperCase();
      const red = cfg.red.toUpperCase();
      expect(productId).not.toBe(cfg.id);
      expect(blue).not.toBe(cfg.blue);
      expect(red).not.toBe(cfg.red);
      expectRefused(await create(restricted.cookies, [{ productId, variantId: blue, quantity: 1 }]), ['items.0']);
      const accepted = await create(restricted.cookies, [{ productId, variantId: red, quantity: 1 }]);
      expect(accepted.status, accepted.raw).toBe(201);
    });

    it('accepts lines in the category, and the order carries no marker (US1-14)', async () => {
      const res = await create(restricted.cookies, [
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: cfg.id, variantId: cfg.red, quantity: 1 },
      ]);
      expect(res.status, res.raw).toBe(201);
      expect(res.raw).not.toContain('noFixedPrice');
    });

    it('FR-087: a CRM opportunity hand-off body is refused the same way', async () => {
      const before = await fingerprint();
      const res = await create(restricted.cookies, [{ productId: SEED_PRODUCT_102_ID, quantity: 2 }], {
        origin: { type: 'crm_opportunity', id: randomUUID() },
      });
      expectRefused(res, ['items.0']);
      expect(await fingerprint()).toEqual(before);
    });

    it('an unrestricted administrator is unchanged', async () => {
      const res = await create(ADMIN, [
        { productId: SEED_PRODUCT_102_ID, quantity: 1 },
        { productId: cfg.id, variantId: cfg.blue, quantity: 1 },
      ]);
      expect(res.status, res.raw).toBe(201);
      expect(res.raw).not.toContain('noFixedPrice');
    });

    it('the API-key order intake does not pass through these paths and is unchanged', async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/external/orders',
        headers: { authorization: `Bearer ${token}`, 'idempotency-key': `aov-${randomUUID()}` },
        payload: {
          lines: [{ sku: 'EXAMPLE-BLUE-002', quantity: 1 }],
          deliveryMethodId: SEED_DELIVERY_METHOD_ID,
          paymentMethodId: SEED_PAYMENT_METHOD_ID,
          deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
          billingAddressId: SEED_ADDRESS_BILLING_ID,
        },
      });
      expect(res.statusCode, res.body).toBe(201);
    });
  });

  describe('admin preview (FR-039)', () => {
    it('answers the refusal, not a per-line message', async () => {
      const res = await preview(restricted.cookies, [
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: cfg.id, variantId: cfg.blue, quantity: 1 },
        { productId: SEED_PRODUCT_102_ID, quantity: 1 },
      ]);
      expectRefused(res, ['items.1', 'items.2']);
    });

    it('a qualifying variant of the same product previews (per variant)', async () => {
      const res = await preview(restricted.cookies, [{ productId: cfg.id, variantId: cfg.red, quantity: 1 }]);
      expect(res.status, res.raw).toBe(200);
      expect(res.raw).not.toContain(CODE);
    });

    it('an unrestricted administrator is unchanged', async () => {
      const res = await preview(ADMIN, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }]);
      expect(res.status, res.raw).toBe(200);
    });
  });

  describe('admin reorder (FR-039)', () => {
    it('refuses by the order’s display order and seeds nothing', async () => {
      const order = await placeAsAdmin([
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: SEED_PRODUCT_102_ID, quantity: 1 },
        { productId: cfg.id, variantId: cfg.red, quantity: 1 },
        { productId: cfg.id, variantId: cfg.blue, quantity: 1 },
      ]);
      const paths = hiddenPaths(order.lines);
      expect(paths).toHaveLength(2);
      const before = await fingerprint();
      const res = await inject('POST', `/api/v1/admin/orders/${order.id}/reorder`, restricted.cookies);
      expectRefused(res, paths);
      expect(await fingerprint()).toEqual(before);

      // The same order: the platform administrator and the buyer reorder it as before.
      const admin = await inject('POST', `/api/v1/admin/orders/${order.id}/reorder`, ADMIN);
      expect(admin.status, admin.raw).toBe(200);
      await completeActiveBaskets();
      const buyer = await inject('POST', `/api/v1/orders/${order.id}/reorder`, CUSTOMER);
      expect(buyer.status, buyer.raw).toBe(200);
    });

    it('an order of qualifying lines only reorders (per variant)', async () => {
      const order = await placeAsAdmin([
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: cfg.id, variantId: cfg.red, quantity: 1 },
      ]);
      const res = await inject('POST', `/api/v1/admin/orders/${order.id}/reorder`, restricted.cookies);
      expect(res.status, res.raw).toBe(200);
    });
  });

  describe('admin clone-to-quote (FR-039, C1)', () => {
    it('refuses by the order’s display order and creates no quote', async () => {
      const order = await placeAsAdmin([
        { productId: cfg.id, variantId: cfg.blue, quantity: 1 },
        { productId: SEED_PRODUCT_103_ID, quantity: 1 },
        { productId: SEED_PRODUCT_102_ID, quantity: 1 },
      ]);
      const paths = hiddenPaths(order.lines);
      expect(paths).toHaveLength(2);
      const before = await fingerprint();
      const res = await inject('POST', `/api/v1/admin/orders/${order.id}/clone-to-quote`, restricted.cookies);
      expectRefused(res, paths);
      expect(await fingerprint()).toEqual(before);

      const admin = await inject('POST', `/api/v1/admin/orders/${order.id}/clone-to-quote`, ADMIN);
      expect(admin.status, admin.raw).toBeLessThan(300);
      const buyer = await inject('POST', `/api/v1/orders/${order.id}/clone-to-quote`, CUSTOMER);
      expect(buyer.raw).not.toContain(CODE);
    });

    it('an order of qualifying lines only clones', async () => {
      const order = await placeAsAdmin([{ productId: cfg.id, variantId: cfg.red, quantity: 1 }]);
      const res = await inject('POST', `/api/v1/admin/orders/${order.id}/clone-to-quote`, restricted.cookies);
      expect(res.status, res.raw).toBeLessThan(300);
    });
  });

  describe('US1-20 — the check is live (OQ-A)', () => {
    it('a product whose catalogue-price row is removed is refused at once, before the flags refresh', async () => {
      const before = await create(restricted.cookies, [{ productId: SEED_PRODUCT_103_ID, quantity: 1 }]);
      expect(before.status, before.raw).toBe(201);
      await fx.setBase(SEED_PRODUCT_103_ID, 'EUR', { product: [], variants: {} });
      try {
        // No `settleFlags`: the flags still hold the row.
        const res = await create(restricted.cookies, [{ productId: SEED_PRODUCT_103_ID, quantity: 1 }]);
        expectRefused(res, ['items.0']);
      } finally {
        await fx.setBase(SEED_PRODUCT_103_ID, 'EUR', { product: tier('7'), variants: {} });
        await settleFlags(h);
      }
    });
  });
});
