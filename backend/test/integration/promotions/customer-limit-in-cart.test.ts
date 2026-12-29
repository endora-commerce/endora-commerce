import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { emptyCustomerBasket } from '../../helpers/customer-basket.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * A promotion needs no coupon and has a usage limit. Once it is used up for this customer, the cart
 * shows the total without it and the order is placed at that total, on every path an order takes.
 * An order that loses the last use to another is refused once, with the total it costs now.
 */
const LIMITS = ['usage_limit_per_customer', 'usage_limit_per_organization', 'usage_limit_global'] as const;
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };

describe('a promotion with a usage limit and no coupon', () => {
  let h: BackendServerHandle;
  let channel: { id: string; code: string };
  let promotion: string;
  let apiKey: string;

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(query, params) as Promise<T[]>;
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: object, cookies: Record<string, string> = CUSTOMER) =>
    h.app.inject({ method, url, cookies, headers: { 'accept-language': 'en' }, ...(payload ? { payload } : {}) });

  interface CartAnswer {
    discountTotal: number;
    appliedPromotions: Array<{ promotionId: string }>;
  }
  async function cartDiscounted(cookies?: Record<string, string>): Promise<boolean> {
    const res = await call('GET', '/api/v1/cart', undefined, cookies);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: CartAnswer }).data.appliedPromotions.some((one) => one.promotionId === promotion);
  }
  async function fillCart(): Promise<void> {
    await emptyCustomerBasket(h, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channel.id });
    const added = await call('POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(added.statusCode, added.body).toBeLessThan(300);
  }
  const chosen = {
    deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
    billingAddressId: SEED_ADDRESS_BILLING_ID,
    deliveryMethodId: SEED_DELIVERY_METHOD_ID,
    paymentMethodId: SEED_PAYMENT_METHOD_ID,
  };
  const place = () => call('POST', '/api/v1/orders', chosen);
  const preview = () =>
    call('POST', '/api/v1/orders/preview-total', {
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    });
  const totalOf = (res: { json(): unknown }) => {
    const data = (res.json() as { data: { total?: number; order?: { total: number } } }).data;
    return data.order?.total ?? data.total!;
  };
  /** An order for one piece by the operator, for the same customer. */
  const placeByOperator = () =>
    call(
      'POST',
      '/api/v1/admin/orders',
      { ...chosen, customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channel.id, items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }] },
      ADMIN,
    );
  /** An order through the order API, by a key whose service account is the same customer. */
  const placeWithApiKey = () =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/external/orders',
      headers: { authorization: `Bearer ${apiKey}`, 'idempotency-key': randomUUID() },
      payload: { ...chosen, lines: [{ sku: 'EXAMPLE-SIMPLE-001', quantity: 1 }] },
    });
  const placeInOneClick = () => call('POST', '/api/v1/quick-order/one-click', { productId: SEED_PRODUCT_101_ID, quantity: 1 });

  async function limitTo(limit: (typeof LIMITS)[number]): Promise<void> {
    promotion = randomUUID();
    await sql(
      `insert into "promotions" ("id", "name", "action_type", "action_config", "is_active", "${limit}", "created_at", "updated_at")
       values (?, 'Once', 'percentage_off_cart', '{"percent": 10}', true, 1, now(), now())`,
      [promotion],
    );
    await h.salesChannels.membershipService.addToChannel(channel.id, 'promotion', promotion);
  }
  const scopeOf = (limit: (typeof LIMITS)[number]): [string, string] =>
    limit === 'usage_limit_per_customer'
      ? ['customer', `${promotion}:${TEST_CUSTOMER_ID}`]
      : limit === 'usage_limit_per_organization'
        ? ['organization', `${promotion}:${TEST_ORGANIZATION_ID}`]
        : ['global', promotion];

  beforeAll(async () => {
    h = await setupBackendServer();
    channel = await h.salesChannels.resolver.getSystemDefault();
    await h.settings.adminService.setValueForSubset('quick_order.one_click_buy_enabled', [channel.code], true, null, {
      actorAdminUserId: null,
    });
    const saved = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/quick-order/preferences',
      cookies: CUSTOMER,
      payload: {
        scope: 'customer',
        scopeId: TEST_CUSTOMER_ID,
        defaultPaymentMethodId: SEED_PAYMENT_METHOD_ID,
        defaultDeliveryMethodId: SEED_DELIVERY_METHOD_ID,
        defaultBillingAddressId: SEED_ADDRESS_BILLING_ID,
        defaultShippingAddressId: SEED_ADDRESS_DELIVERY_ID,
      },
    });
    expect(saved.statusCode, saved.body).toBeLessThan(300);
    const key = await call(
      'POST',
      '/api/v1/admin/api-keys',
      {
        name: 'Usage limit',
        scopes: ['orders:read', 'orders:write'],
        binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: channel.id, customerAccountId: TEST_CUSTOMER_ID },
      },
      ADMIN,
    );
    expect(key.statusCode, key.body).toBe(201);
    apiKey = (key.json() as { data: { bearerToken: string } }).data.bearerToken;
  }, 60_000);
  beforeEach(async () => {
    await sql('truncate table "promotions" cascade');
    await sql('truncate table "promotion_usage_counters"');
  });
  afterAll(async () => {
    await sql('truncate table "promotions" cascade');
    await teardownBackendServer(h);
  });

  it.each(LIMITS)('leaves the cart and the order once it is used up: %s', async (limit) => {
    await limitTo(limit);
    await fillCart();
    expect(await cartDiscounted()).toBe(true);
    const first = await place();
    expect(first.statusCode, first.body).toBe(201);

    await fillCart();
    expect(await cartDiscounted()).toBe(false);
    const shown = totalOf(await preview());
    expect(shown).toBeGreaterThan(totalOf(first));
    const second = await place();
    expect(second.statusCode, second.body).toBe(201);
    expect(totalOf(second)).toBe(shown);
  });

  it.each([
    ['by an operator', () => placeByOperator()],
    ['in one click', () => placeInOneClick()],
    ['with an API key, counted for the service account of the key', () => placeWithApiKey()],
  ])('leaves an order placed %s once the customer has used it up', async (_how, order) => {
    await limitTo('usage_limit_per_customer');
    const first = await order();
    expect(first.statusCode, first.body).toBe(201);
    const second = await order();
    expect(second.statusCode, second.body).toBe(201);
    expect(totalOf(second)).toBeGreaterThan(totalOf(first));
  });

  it.each(LIMITS)('refuses once the order that loses the last use, and says what it costs now: %s', async (limit) => {
    await limitTo(limit);
    await fillCart();
    expect(await cartDiscounted()).toBe(true);
    // Another order holds the last use and has not committed yet.
    let taken!: () => void;
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (taken = resolve));
    const committed = new Promise<void>((resolve) => (finish = resolve));
    const other = h.em().transactional(async (tx) => {
      await tx.execute(
        `insert into "promotion_usage_counters" ("id", "scope_type", "scope_key", "count") values (?, ?, ?, 1)`,
        [randomUUID(), ...scopeOf(limit)],
      );
      taken();
      await committed;
    });
    await held;
    const pending = place();
    pending.catch(() => undefined);
    const waiting = async () =>
      (await sql(`select 1 from "pg_stat_activity" where "datname" = current_database() and "wait_event_type" = 'Lock'`)).length > 0;
    await expect.poll(waiting, { timeout: 10_000 }).toBe(true);
    finish();
    await other;
    const refused = await pending;

    expect(refused.statusCode, refused.body).toBe(409);
    const { error } = refused.json() as { error: { code: string; details: { total: string; currency: string } } };
    expect(error).toMatchObject({
      code: ERROR_CODES.PROMOTION_USAGE_LIMIT_REACHED,
      details: { promotionId: promotion, currency: 'PLN' },
    });
    expect(await cartDiscounted()).toBe(false);
    const again = await place();
    expect(again.statusCode, again.body).toBe(201);
    expect(Number(error.details.total)).toBe(totalOf(again));
  });

  it('is shown to a visitor, whom a limit per customer cannot know, and gone after the sign-in', async () => {
    await limitTo('usage_limit_per_customer');
    await fillCart();
    expect((await place()).statusCode).toBe(201);
    const added = await call('POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 }, {});
    expect(added.statusCode, added.body).toBeLessThan(300);
    const visitor = Object.fromEntries(added.cookies.map((cookie) => [cookie.name, cookie.value]));
    expect(await cartDiscounted(visitor)).toBe(true);
    await fillCart();
    expect(await cartDiscounted()).toBe(false);
  });
});
