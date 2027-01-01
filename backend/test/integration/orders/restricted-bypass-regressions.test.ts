import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AdminProductVisibilityPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupVisibilityLinesFixture, type VisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';
import { ADMIN, call, roleWith, scopePort } from '../product_visibility_rules/fixtures.js';

interface Line {
  product_id: string;
  variant_id: string | null;
  quantity: number;
}

/**
 * Spec 202 T127 (FR-096, FR-097; US5-9 intake half, US5-10; D2, D4, D8) — the paths that stay
 * unchecked by the admin product visibility rules, pinned against a later change. Every case passes
 * before block 9a-3.
 *
 *  - The external order intake (`POST /api/v1/external/orders`, an `orders:write` key) places an
 *    order holding a product outside every category with the module on: an API key acts with the
 *    system scope (D2). A restricted administrator cannot create such a key (FR-098).
 *  - An administrator impersonating a customer acts as that customer on the buyer routes: the buyer
 *    reorder and clone-to-quote copy the customer's stored order line for line and never ask the
 *    port (D4) — for an unrestricted administrator, and for one whose role was mapped after the
 *    session started (the D8 window). A restricted administrator cannot start a session (FR-099).
 */
describe('paths that stay unchecked by the visibility categories (spec 202, T127)', () => {
  let h: BackendServerHandle;
  let fx: VisibilityLinesFixture;
  let orderId: string;
  let storedLines: Line[];
  let asked: string[];
  let restore: () => void;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const completeActiveBaskets = () =>
    sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
  const sorted = (lines: Line[]) =>
    lines
      .map((l) => ({ product_id: l.product_id, variant_id: l.variant_id ?? null, quantity: Number(l.quantity) }))
      .sort((a, b) => `${a.product_id}${a.variant_id}`.localeCompare(`${b.product_id}${b.variant_id}`));
  const hiddenLines = () => [
    { productId: SEED_PRODUCT_101_ID, quantity: 1 },
    { productId: SEED_PRODUCT_102_ID, quantity: 2 },
    { productId: fx.cfg.id, variantId: fx.cfg.blue, quantity: 3 },
  ];

  /** Start an impersonation of the test customer; the session cookie it mints. */
  const impersonate = async (cookies: Record<string, string>) => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/impersonate`,
      cookies,
      payload: { reason: 'spec 202 T127' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const raw = [res.headers['set-cookie'] ?? []].flat().join('\n');
    const m = /b2b_session=([^;]+)/.exec(raw);
    if (!m) throw new Error(`no session cookie in: ${raw}`);
    return { b2b_session: decodeURIComponent(m[1]!) };
  };

  /** The buyer reorder and clone of the stored order, under `session`; each copies the order's lines. */
  const expectBuyerPathsUnchecked = async (session: Record<string, string>) => {
    asked.length = 0;
    await completeActiveBaskets();
    const reorder = await h.app.inject({ method: 'POST', url: `/api/v1/orders/${orderId}/reorder`, cookies: session });
    expect(reorder.statusCode, reorder.body).toBe(200);
    const { cartId, unavailableItems } = reorder.json().data as { cartId: string; unavailableItems: unknown[] };
    expect(unavailableItems).toEqual([]);
    expect(sorted(await sql<Line>(`select "product_id", "variant_id", "quantity" from "cart_items" where "cart_id" = ?`, [cartId]))).toEqual(storedLines);

    const clone = await h.app.inject({ method: 'POST', url: `/api/v1/orders/${orderId}/clone-to-quote`, cookies: session });
    expect(clone.statusCode, clone.body).toBeLessThan(300);
    const quoteId = (clone.json().data as { quoteRequestId: string }).quoteRequestId;
    expect(
      sorted(await sql<Line>(`select "product_id", "variant_id", "quantity" from "quote_request_items" where "quote_request_id" = ?`, [quoteId])),
    ).toEqual(storedLines);

    expect(asked).not.toContain('assertLinesInCategory');
    await completeActiveBaskets();
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await setupVisibilityLinesFixture(h);
    await completeActiveBaskets();
    const placed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders',
      cookies: ADMIN,
      payload: {
        customerAccountId: TEST_CUSTOMER_ID,
        salesChannelId: fx.channelId,
        items: hiddenLines(),
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
      },
    });
    expect(placed.statusCode, placed.body).toBe(201);
    orderId = placed.json().data.id;
    storedLines = sorted(await sql<Line>(`select "product_id", "variant_id", "quantity" from "order_items" where "order_id" = ?`, [orderId]));
    expect(storedLines.map((l) => l.product_id)).toContain(SEED_PRODUCT_102_ID);

    // Record the port's line refusal: the paths below must never reach it.
    asked = [];
    const port = scopePort(h) as AdminProductVisibilityPort;
    const original = port.assertLinesInCategory;
    port.assertLinesInCategory = function (this: unknown, ...args: Parameters<AdminProductVisibilityPort['assertLinesInCategory']>) {
      asked.push('assertLinesInCategory');
      return original.apply(this, args);
    };
    restore = () => {
      port.assertLinesInCategory = original;
    };
  }, 5 * 60_000);

  afterAll(async () => {
    restore?.();
    if (!h) return;
    await completeActiveBaskets();
    await fx?.teardown();
    await teardownBackendServer(h);
  });

  it('the port spy is live: the restricted administrator’s own admin create asks it (control)', async () => {
    asked.length = 0;
    const refused = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/orders/preview',
      cookies: fx.restricted.cookies,
      payload: { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: fx.channelId, items: hiddenLines() },
    });
    expect(refused.statusCode, refused.body).toBe(422);
    expect(asked).toContain('assertLinesInCategory');
  });

  it('the external order intake places an out-of-category product with an orders:write key (US5-9, FR-096)', async () => {
    const key = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      cookies: ADMIN,
      payload: {
        name: `pvr-9a3-intake-${randomUUID().slice(0, 8)}`,
        scopes: ['orders:read', 'orders:write'],
        binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: fx.channelId, customerAccountId: TEST_CUSTOMER_ID },
      },
    });
    expect(key.statusCode, key.body).toBe(201);
    const [hidden] = await sql<{ sku: string }>(`select "sku" from "products" where "id" = ?`, [SEED_PRODUCT_102_ID]);

    asked.length = 0;
    await completeActiveBaskets();
    const placed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/external/orders',
      headers: { authorization: `Bearer ${key.json().data.bearerToken}`, 'idempotency-key': `pvr-9a3-${randomUUID()}` },
      payload: {
        lines: [{ sku: hidden!.sku, quantity: 1 }],
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
      },
    });
    expect(placed.statusCode, placed.body).toBe(201);
    const items = await sql<{ product_id: string }>(`select "product_id" from "order_items" where "order_id" = ?`, [placed.json().data.id]);
    expect(items.map((i) => i.product_id)).toEqual([SEED_PRODUCT_102_ID]);
    expect(asked).not.toContain('assertLinesInCategory');
    await sql(`delete from "api_keys" where "id" = ?`, [key.json().data.apiKey.id]);
  });

  it('an unrestricted administrator impersonating the customer reorders and clones the order as it is (US5-10, FR-097)', async () => {
    await expectBuyerPathsUnchecked(await impersonate(ADMIN));
  });

  it('a session started before the role was mapped reorders and clones the order as it is (D8 window, FR-097)', async () => {
    const role = await roleWith(h, ['customers:impersonate', 'customers:read', 'orders:read'], 'pvr_bypass_d8');
    const session = await impersonate(role.cookies);
    const category = await call(h, 'GET', '/overview');
    const categoryId = (category.body.data.categories as Array<{ id: string; name: string }>).find((c) => c.name === fx.categoryName)!.id;
    const mapped = await call(h, 'PUT', `/role-mappings/${role.roleId}`, { payload: { target: { kind: 'category', categoryId } } });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    await expectBuyerPathsUnchecked(session);
  });
});
