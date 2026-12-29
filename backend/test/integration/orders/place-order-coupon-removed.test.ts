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
import { OTHER_TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3638 — a buyer never pays more than their cart showed without being told. A coupon that
 * stopped counting after the last cart read refuses the order, which names it, says why and what
 * the order costs now; the coupon is off the cart, and the same order placed again goes through at
 * that total. The cart read says the same when it comes first.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const CODE = 'SPRING10';

describe('an order whose coupon stopped counting', () => {
  let h: BackendServerHandle;
  let channel: { id: string; code: string };
  let promotion: string;
  let coupon: string | null;

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(query, params) as Promise<T[]>;
  const call = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: CUSTOMER, headers: { 'accept-language': 'en' }, ...(payload ? { payload } : {}) });
  const place = (extra: Record<string, unknown> = {}) =>
    call('POST', '/api/v1/orders', {
      deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      ...extra,
    });
  const enterCoupon = () => call('POST', '/api/v1/cart/coupon', { code: CODE });
  interface CartAnswer {
    discount: { code: string } | null;
    couponDroppedThisRead: { code: string; reason: string } | null;
  }
  async function readCart(): Promise<CartAnswer> {
    const res = await call('GET', '/api/v1/cart');
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: CartAnswer }).data;
  }
  const storedCode = async () =>
    (
      await sql<{ code: string | null }>(
        `select "applied_promotion_code" as "code" from "carts" where "customer_account_id" = ? and "sales_channel_id" = ? and "status" = 'active'`,
        [TEST_CUSTOMER_ID, channel.id],
      )
    )[0]?.code;
  const orderCount = async () => Number((await sql<{ n: string }>(`select count(*) as "n" from "orders"`))[0]!.n);

  /** 10 % off for the code, kept on the promotion itself or in a coupon of its own. */
  async function offer(own: { scope: 'per_coupon' | 'shared_batch' } | null = null): Promise<void> {
    promotion = randomUUID();
    coupon = own ? randomUUID() : null;
    await sql(
      `insert into "promotions" ("id", "name", "code", "action_type", "action_config", "is_active", "created_at", "updated_at")
       values (?, 'Spring', ?, 'percentage_off_cart', '{"percent": 10}', true, now(), now())`,
      [promotion, own ? null : CODE],
    );
    if (own) {
      await sql(
        `insert into "promotion_coupons" ("id", "promotion_id", "code", "limit_scope", "is_active", "created_at") values (?, ?, ?, ?, true, now())`,
        [coupon, promotion, CODE, own.scope],
      );
    }
    await h.salesChannels.membershipService.addToChannel(channel.id, 'promotion', promotion);
  }
  async function cartWithCoupon(): Promise<void> {
    await emptyCustomerBasket(h, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channel.id });
    const added = await call('POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(added.statusCode, added.body).toBeLessThan(300);
    const entered = await enterCoupon();
    expect(entered.statusCode, entered.body).toBeLessThan(300);
    expect((await readCart()).discount?.code).toBe(CODE);
  }
  const limit = (column: string) => sql(`update "promotions" set "${column}" = 1 where "id" = ?`, [promotion]);
  /** Restricts the promotion to somebody else: an organization or a customer group the buyer is not in. */
  async function meantFor(column: 'organization_id' | 'customer_group_id', table: 'organizations' | 'customer_groups'): Promise<void> {
    const other = randomUUID();
    if (table === 'customer_groups') {
      await sql(`insert into "customer_groups" ("id", "code", "name", "created_at", "updated_at") values (?, ?, 'Other', now(), now())`, [other, other]);
    }
    await sql(`update "promotions" set "${column}" = ? where "id" = ?`, [table === 'organizations' ? OTHER_TEST_ORGANIZATION_ID : other, promotion]);
  }
  const used = (scope: string, key: string) =>
    sql(`insert into "promotion_usage_counters" ("id", "scope_type", "scope_key", "count") values (?, ?, ?, 1)`, [randomUUID(), scope, key]);

  const CASES: Array<[string, string, () => Promise<unknown>, Parameters<typeof offer>[0]?]> = [
    ['its end date passed', 'expired', () => sql(`update "promotions" set "valid_until" = '2020-01-01' where "id" = ?`, [promotion])],
    ['its promotion was switched off', 'invalid_code', () => sql(`update "promotions" set "is_active" = false where "id" = ?`, [promotion])],
    ['its minimum spend rose', 'below_min_spend', () => sql(`update "promotions" set "min_cart_subtotal" = 100000 where "id" = ?`, [promotion])],
    ['it left the sales channel', 'wrong_channel', () => sql(`delete from "sales_channel_promotions" where "promotion_id" = ?`, [promotion])],
    ['it became one for another organization', 'wrong_organization', () => meantFor('organization_id', 'organizations')],
    ['it became one for another customer group', 'wrong_customer_group', () => meantFor('customer_group_id', 'customer_groups')],
    [
      'everybody together used it up',
      'usage_limit_reached',
      async () => [await limit('usage_limit_global'), await used('global', promotion)],
    ],
    [
      'the organization used it up',
      'usage_limit_reached',
      async () => [await limit('usage_limit_per_organization'), await used('organization', `${promotion}:${TEST_ORGANIZATION_ID}`)],
    ],
    [
      'the customer used it up',
      'usage_limit_reached',
      async () => [await limit('usage_limit_per_customer'), await used('customer', `${promotion}:${TEST_CUSTOMER_ID}`)],
    ],
    [
      'the one coupon was used up',
      'usage_limit_reached',
      async () => [await limit('usage_limit_global'), await used('coupon', coupon!)],
      { scope: 'per_coupon' },
    ],
  ];

  beforeAll(async () => {
    h = await setupBackendServer();
    channel = await h.salesChannels.resolver.getSystemDefault();
  }, 60_000);
  beforeEach(async () => {
    await sql('truncate table "promotions" cascade');
    await sql('truncate table "promotion_usage_counters"');
  });
  afterAll(async () => {
    await sql('truncate table "promotions" cascade');
    await teardownBackendServer(h);
  });

  async function refusedAndPlacedAgain(refused: Awaited<ReturnType<typeof place>>, reason: string): Promise<void> {
    expect(refused.statusCode, refused.body).toBe(409);
    const { error } = refused.json() as { error: { message: string; details: { total: string } } };
    expect(error).toMatchObject({
      code: ERROR_CODES.ORDER_COUPON_REMOVED,
      details: { couponCode: CODE, reason, currency: 'PLN', total: expect.stringMatching(/^\d+\.\d\d$/) as string },
    });
    expect(error.message).toContain(CODE);
    expect(error.message).toContain(error.details.total);
    expect(await storedCode()).toBeNull();
    const again = await place();
    expect(again.statusCode, again.body).toBe(201);
    expect((again.json() as { data: { total: number } }).data.total).toBe(Number(error.details.total));
  }

  it.each(CASES)('is refused once because %s: %s', async (_why, reason, stop, own) => {
    await offer(own);
    await cartWithCoupon();
    await stop();
    const before = await orderCount();
    const refused = await place();
    expect(await orderCount()).toBe(before);
    await refusedAndPlacedAgain(refused, reason);
  });

  it('answers about the coupon, not about a higher total, when the request says what the buyer was shown', async () => {
    await offer();
    await cartWithCoupon();
    await CASES[0]![2]();
    const refused = await place({ expectedTotal: { amount: '0.01', currency: 'PLN' } });
    await refusedAndPlacedAgain(refused, 'expired');
  });

  it.each(CASES)('is not placed at all when the cart is read first, which takes the coupon off because %s: %s', async (_why, reason, stop, own) => {
    await offer(own);
    await cartWithCoupon();
    await stop();
    expect(await readCart()).toMatchObject({ couponDroppedThisRead: { code: CODE, reason }, discount: null });
    expect(await storedCode()).toBeNull();
    expect((await place()).statusCode).toBe(201);
  });

  it.each([
    ['a code on the promotion', null, () => ['global', promotion] as const],
    ['a coupon of its own', { scope: 'per_coupon' }, () => ['coupon', coupon!] as const],
  ] as const)('gives the same answer when another order takes the last use meanwhile: %s', async (_kind, own, scope) => {
    await offer(own);
    await limit('usage_limit_global');
    await cartWithCoupon();
    let taken!: () => void;
    let finish!: () => void;
    const held = new Promise<void>((resolve) => (taken = resolve));
    const committed = new Promise<void>((resolve) => (finish = resolve));
    const other = h.em().transactional(async (tx) => {
      await tx.execute(`insert into "promotion_usage_counters" ("id", "scope_type", "scope_key", "count") values (?, ?, ?, 1)`, [
        randomUUID(),
        ...scope(),
      ]);
      taken();
      await committed;
    });
    await held;
    const pending = place();
    pending.catch(() => undefined);
    await expect
      .poll(async () => (await sql(`select 1 from "pg_stat_activity" where "datname" = current_database() and "wait_event_type" = 'Lock'`)).length, {
        timeout: 10_000,
      })
      .toBeGreaterThan(0);
    finish();
    await other;
    await refusedAndPlacedAgain(await pending, 'usage_limit_reached');
  });

  it('is placed, and keeps its coupon, when the coupon counts and another promotion left it nothing', async () => {
    await offer();
    const better = randomUUID();
    await sql(
      `insert into "promotions" ("id", "name", "action_type", "action_config", "priority", "is_active", "created_at", "updated_at")
       values (?, 'Everything free', 'percentage_off_cart', '{"percent": 100}', 10, true, now(), now())`,
      [better],
    );
    await cartWithCoupon();
    await h.salesChannels.membershipService.addToChannel(channel.id, 'promotion', better);
    expect(await readCart()).toMatchObject({ couponDroppedThisRead: null });
    expect(await storedCode()).toBe(CODE);
    const placed = await place();
    expect(placed.statusCode, placed.body).toBe(201);
  });

  it('stays on the cart, and counts, while it is meant for the buyer’s own organization and group', async () => {
    const own = randomUUID();
    await sql(`insert into "customer_groups" ("id", "code", "name", "created_at", "updated_at") values (?, ?, 'Own', now(), now())`, [own, own]);
    const [account] = await sql<{ group: string | null }>(`select "customer_group_id" as "group" from "customer_accounts" where "id" = ?`, [TEST_CUSTOMER_ID]);
    await sql(`update "customer_accounts" set "customer_group_id" = ? where "id" = ?`, [own, TEST_CUSTOMER_ID]);
    try {
      await offer();
      await sql(`update "promotions" set "organization_id" = ?, "customer_group_id" = ? where "id" = ?`, [TEST_ORGANIZATION_ID, own, promotion]);
      await cartWithCoupon();
      expect(await readCart()).toMatchObject({ couponDroppedThisRead: null, discount: { code: CODE } });
      expect((await place()).statusCode).toBe(201);
      // The buyer leaves the group: the next cart says why the coupon went.
      await cartWithCoupon();
      await sql(`update "customer_accounts" set "customer_group_id" = ? where "id" = ?`, [account!.group, TEST_CUSTOMER_ID]);
      await refusedAndPlacedAgain(await place(), 'wrong_customer_group');
    } finally {
      await sql(`update "customer_accounts" set "customer_group_id" = ? where "id" = ?`, [account!.group, TEST_CUSTOMER_ID]);
    }
  });

  it.each(CASES.filter(([, reason]) => /^(wrong_|usage_)/.test(reason)))('cannot be entered on the cart either because %s: %s', async (_why, reason, stop, own) => {
    await offer(own);
    await emptyCustomerBasket(h, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: channel.id });
    await call('POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    await stop();
    const refused = await enterCoupon();
    expect(refused.statusCode, refused.body).toBe(422);
    expect((refused.json() as { error: unknown }).error).toMatchObject({ code: 'CART_COUPON_REJECTED', details: { reason } });
    expect(await storedCode()).toBeNull();
  });
});
