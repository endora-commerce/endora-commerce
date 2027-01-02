import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { CartApprovalLimitService } from '../../../../packages/modules/carts/src/backend/services/cart-approval-limit-service.js';
import type { CartPlacementApplyPort } from '../../../../packages/modules/carts/src/ports/index.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { seedCartOrganization, type CartFixtureOrganization } from '../../helpers/cart-approval-roles.js';
import { emptyCustomerBasket } from '../../helpers/customer-basket.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { promotionServiceFor } from '../../helpers/promotion-service.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/225-cart-approval-limit/` — a cart worth no more than the Organization's
 * limit is ordered with nobody asked, and any other as before.
 *
 * Every limit here is set from the net value the cart itself answers, so the
 * fixture's prices are never written down.
 */
const LIMIT = '/api/v1/organization/cart-approval-limit';

interface CartAnswer {
  id: string;
  approvalStatus: string;
  primaryCta: string;
  approvalLimit: { amount: number; currency: string } | null;
  couponDroppedThisRead: { code: string; reason: string } | null;
  items: Array<{ id: string; quantity: number }>;
  grandTotal: { amount: number };
}

describe('carts — automatic approval of a cart up to the organization limit', () => {
  let h: BackendServerHandle;
  let org: CartFixtureOrganization;
  let channelId: string;
  let addressId: string;
  const mailer = new InMemoryMailer();
  const RUN = randomUUID().slice(0, 8);
  let promotionId: string;
  const CODE = `LIMIT${RUN}`.toUpperCase();

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(query, params) as Promise<T[]>;

  type Who = 'member' | 'trusted' | 'approver' | 'boundApprover' | 'operator';
  function call(who: Who, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: Record<string, unknown>) {
    const cookie = who === 'operator' ? 'stub-admin-session' : org.actors[who]!.cookie;
    return h.app.inject({
      method,
      url,
      cookies: { b2b_session: cookie },
      headers: {
        ...(who === 'operator' ? {} : { 'x-sales-channel': 'pl_retail' }),
        'accept-language': 'en',
        ...(payload ? { 'content-type': 'application/json' } : {}),
      },
      ...(payload ? { payload } : {}),
    });
  }
  async function ok<T>(res: ReturnType<typeof call>): Promise<T> {
    const answer = await res;
    expect(answer.statusCode, answer.body).toBeLessThan(300);
    return (answer.json() as { data: T }).data;
  }
  async function refused(res: ReturnType<typeof call>): Promise<{ status: number; code: string; details?: unknown }> {
    const answer = await res;
    const { code, details } = (answer.json() as { error: { code: string; details?: unknown } }).error;
    return { status: answer.statusCode, code, details };
  }

  const readCart = (who: Who = 'member') => ok<CartAnswer>(call(who, 'GET', '/api/v1/cart'));
  const setLimit = (amount: number | null, currency = 'PLN') =>
    ok(call('approver', 'PUT', LIMIT, { limit: amount === null ? null : { amount: Number(amount.toFixed(2)), currency } }));
  const place = (who: Who = 'member') =>
    call(who, 'POST', '/api/v1/orders', {
      deliveryAddressId: addressId,
      billingAddressId: addressId,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    });
  const approve = (cartId: string) => ok(call('approver', 'POST', `/api/v1/organization/carts/${cartId}/approve`, {}));
  const submit = () => call('member', 'POST', '/api/v1/cart/submit-for-approval');
  /** How often the cart was sent to its approvers; each gets a message of their own. */
  const asked = (cartId: string) =>
    mailer.sent.filter(
      (m) =>
        m.meta?.['cartId'] === cartId &&
        m.meta['kind'] === 'cart_approval_requested' &&
        m.to === org.actors['approver']!.email,
    ).length;
  const history = (cartId: string, action: string) =>
    sql<{ actor: string; from: string | null; to: string | null; metadata: Record<string, unknown> }>(
      `select "actor_type" as "actor", "from_state" as "from", "to_state" as "to", "metadata"
         from "cart_audit_entries" where "cart_id" = ? and "action" = ? order by "occurred_at"`,
      [cartId, action],
    );
  const stored = async (cartId: string) =>
    (await sql<{ status: string; approval: string }>(
      `select "status", "approval_status" as "approval" from "carts" where "id" = ?`,
      [cartId],
    ))[0]!;
  const platformAudit = () =>
    sql<Record<string, unknown>>(
      `select "state_before" as "before", "state_after" as "after", "actor_customer_account_id" as "member", "actor_admin_user_id" as "operator"
         from "audit_log_entries" where "action" = 'cart.approval_limit_set' and "object_id" = ? order by "acted_at"`,
      [org.organizationId],
    );

  const expireCoupon = () => sql(`update "promotions" set "valid_until" = '2020-01-01' where "id" = ?`, [promotionId]);

  /** A basket of one line; answers it as the buyer reads it. */
  async function basket(who: 'member' | 'trusted' = 'member'): Promise<CartAnswer> {
    await emptyCustomerBasket(h, { customerAccountId: org.actors[who]!.id, salesChannelId: channelId });
    await ok(call(who, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 }));
    return readCart(who);
  }

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    channelId = (await h.em().findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;
    org = await seedCartOrganization(h, {
      label: 'Approval limit',
      approvalRequired: true,
      members: {
        member: 'member',
        trusted: { permissions: ['carts.create', 'carts.edit', 'carts.order_without_approval', 'orders.place'] },
        approver: 'administrator',
        // Approves carts, and their own need approval.
        boundApprover: { permissions: ['carts.create', 'carts.edit', 'carts.approve', 'orders.place'] },
      },
    });
    addressId = (
      await ok<{ id: string }>(
        call('approver', 'POST', '/api/v1/organizations/mine/addresses', {
          kind: 'delivery',
          recipientName: 'Approval limit',
          street: 'ul. Limitu 1',
          city: 'Warszawa',
          postalCode: '00-775',
          country: 'PL',
          isDefault: true,
        }),
      )
    ).id;
    promotionId = (
      await promotionServiceFor(h).create({
        code: CODE,
        name: `Approval limit ${RUN}`,
        priority: 1_000_000,
        stopFurther: true,
        action: { type: 'percentage_off_cart', percent: 10 },
        rule: { kind: 'all' },
      })
    ).id;
    await sql(`update "sales_channel_promotions" set "sales_channel_id" = ? where "promotion_id" = ?`, [channelId, promotionId]);
  }, 60_000);

  beforeEach(async () => {
    await sql(`update "promotions" set "valid_until" = null where "id" = ?`, [promotionId]);
    await setLimit(null);
  });

  afterAll(async () => {
    org.release();
    await sql(`update "promotions" set "is_active" = false where "id" = ?`, [promotionId]);
    await teardownBackendServer(h);
  });

  describe('setting it', () => {
    it('is the approver’s, who reads, changes and removes it; the audit names no amount', async () => {
      const before = (await platformAudit()).length;
      expect(await ok(call('approver', 'GET', LIMIT))).toEqual({ limit: null, updatedAt: null });
      const limit = { amount: 250.5, currency: 'PLN' };
      const answer = await ok(call('approver', 'PUT', LIMIT, { limit }));
      expect(answer).toEqual({ limit, updatedAt: expect.any(String) as string });
      expect(await ok(call('approver', 'GET', LIMIT))).toEqual(answer);
      // The same limit again changes nothing and records nothing.
      await ok(call('approver', 'PUT', LIMIT, { limit }));
      await ok(call('approver', 'PUT', LIMIT, { limit: { amount: 300, currency: 'PLN' } }));
      await ok(call('approver', 'PUT', LIMIT, { limit: null }));
      expect(await ok(call('approver', 'GET', LIMIT))).toEqual({ limit: null, updatedAt: null });
      const by = { member: org.actors['approver']!.id, operator: null };
      expect((await platformAudit()).slice(before)).toEqual([
        { before: { isSet: false }, after: { isSet: true, changedFields: ['amount', 'currency'] }, ...by },
        { before: { isSet: true }, after: { isSet: true, changedFields: ['amount'] }, ...by },
        { before: { isSet: true }, after: { isSet: false, changedFields: ['amount', 'currency'] }, ...by },
      ]);
    });

    it('is refused to a member who approves no carts', async () => {
      const expected = { status: 403, code: ERROR_CODES.ORGANIZATION_PERMISSION_REQUIRED };
      expect(await refused(call('member', 'GET', LIMIT))).toMatchObject(expected);
      expect(await refused(call('member', 'PUT', LIMIT, { limit: null }))).toMatchObject(expected);
    });

    it('is read, and not set, by an approver whose own carts need approval', async () => {
      await setLimit(100);
      expect(await ok(call('boundApprover', 'GET', LIMIT))).toMatchObject({ limit: { amount: 100, currency: 'PLN' } });
      for (const limit of [{ amount: 1_000_000, currency: 'PLN' }, null]) {
        expect(await refused(call('boundApprover', 'PUT', LIMIT, { limit }))).toMatchObject({
          status: 403,
          code: ERROR_CODES.ORGANIZATION_PERMISSION_REQUIRED,
          details: { permission: 'carts.order_without_approval' },
        });
      }
      expect(await ok(call('approver', 'GET', LIMIT))).toMatchObject({ limit: { amount: 100, currency: 'PLN' } });
    });

    it.each([
      { amount: 0, currency: 'PLN' },
      { amount: -5, currency: 'PLN' },
      { amount: 10.005, currency: 'PLN' },
      { amount: 10, currency: 'zloty' },
    ])('refuses %j', async (limit) => {
      expect(await refused(call('approver', 'PUT', LIMIT, { limit }))).toMatchObject({ status: 400 });
    });

    it('two changes at once leave one limit', async () => {
      await Promise.all([setLimit(100), setLimit(200), setLimit(300)]);
      expect(
        await sql(`select 1 from "cart_approval_limits" where "organization_id" = ?`, [org.organizationId]),
      ).toHaveLength(1);
    });

    it('is the operator’s too, for an organization that exists', async () => {
      const url = `/api/v1/admin/organizations/${org.organizationId}/cart-approval-limit`;
      const limit = { amount: 99.99, currency: 'EUR' };
      expect(await ok(call('operator', 'PUT', url, { limit }))).toMatchObject({ limit });
      expect(await ok(call('operator', 'GET', url))).toMatchObject({ limit });
      expect(await ok(call('approver', 'GET', LIMIT))).toMatchObject({ limit });
      expect((await platformAudit()).at(-1)).toMatchObject({ member: null, operator: expect.any(String) as string });
      const page = (await call('operator', 'GET', `/api/v1/admin/organizations/${org.organizationId}/history`)).json() as {
        data: Array<{ action: string; actor: { kind: string }; after: unknown }>;
      };
      expect(page.data[0]).toMatchObject({
        action: 'cart.approval_limit_set',
        actor: { kind: 'admin' },
        after: { changedFields: ['amount', 'currency'] },
      });
      for (const id of [randomUUID(), 'not-an-id']) {
        expect(await refused(call('operator', 'GET', `/api/v1/admin/organizations/${id}/cart-approval-limit`))).toMatchObject({
          status: 404,
        });
      }
    });
  });

  it('with no limit a cart is sent for approval as before', async () => {
    const cart = await basket();
    expect(cart).toMatchObject({ approvalStatus: 'not_required', primaryCta: 'submit_for_approval', approvalLimit: null });
    expect(await refused(place())).toMatchObject({ status: 409, code: ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED });
  });

  it('a cart worth exactly the limit is ordered with nobody asked, and its history says so', async () => {
    const { id, grandTotal } = await basket();
    await setLimit(grandTotal.amount);
    const limit = { amount: grandTotal.amount, currency: 'PLN' };
    expect(await readCart()).toMatchObject({ approvalStatus: 'not_required', primaryCta: 'checkout', approvalLimit: limit });
    expect(await refused(submit())).toMatchObject({ status: 422, code: ERROR_CODES.CART_APPROVAL_NOT_REQUIRED });

    const placed = await place();
    expect(placed.statusCode, placed.body).toBe(201);
    expect(await stored(id)).toEqual({ status: 'completed', approval: 'not_required' });
    expect(await history(id, 'approval_auto_granted')).toEqual([
      {
        actor: 'system',
        from: null,
        to: null,
        metadata: { limit: limit.amount.toFixed(2), amount: limit.amount.toFixed(2), currency: 'PLN' },
      },
    ]);
    expect(asked(id)).toBe(0);

    // Lowered afterwards, the limit takes nothing back.
    await setLimit(0.01);
    expect(await stored(id)).toEqual({ status: 'completed', approval: 'not_required' });
  });

  it('one grosz over the limit needs approval, and the cart still names the limit', async () => {
    const { grandTotal } = await basket();
    const amount = Number((grandTotal.amount - 0.01).toFixed(2));
    await setLimit(amount);
    expect(await readCart()).toMatchObject({
      primaryCta: 'submit_for_approval',
      approvalLimit: { amount, currency: 'PLN' },
    });
    expect(await refused(place())).toMatchObject({ status: 409, code: ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED });
    expect((await submit()).statusCode).toBe(200);
  });

  it('a limit in another currency covers nothing', async () => {
    await basket();
    await setLimit(1_000_000, 'EUR');
    expect(await readCart()).toMatchObject({ primaryCta: 'submit_for_approval' });
    expect(await refused(place())).toMatchObject({ code: ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED });
  });

  it('a line that takes the cart over the limit makes it need approval', async () => {
    const { grandTotal } = await basket();
    await setLimit(grandTotal.amount);
    expect(await readCart()).toMatchObject({ primaryCta: 'checkout' });
    // The answer to the change says it at once.
    expect(
      await ok(call('member', 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_102_ID, quantity: 1 })),
    ).toMatchObject({ primaryCta: 'submit_for_approval' });
  });

  it('the discount counts, and a coupon lost before the order takes the cart over the limit', async () => {
    const { id, grandTotal } = await basket();
    await ok(call('member', 'POST', '/api/v1/cart/coupon', { code: CODE }));
    const discounted = await readCart();
    expect(discounted.grandTotal.amount).toBeLessThan(grandTotal.amount);
    await setLimit(discounted.grandTotal.amount);
    expect(await readCart()).toMatchObject({ primaryCta: 'checkout' });

    await expireCoupon();
    expect(await refused(place())).toMatchObject({ status: 409, code: ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED });
    expect(await stored(id)).toMatchObject({ status: 'active' });
    // The cart page tells both: the coupon came off, and approval is needed.
    expect(await readCart()).toMatchObject({
      approvalStatus: 'not_required',
      primaryCta: 'submit_for_approval',
      couponDroppedThisRead: { code: CODE, reason: 'expired' },
    });
    expect(await refused(place())).toMatchObject({ code: ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED });
    expect(asked(id)).toBe(0);
  });

  it('a cart that waits keeps waiting when the limit is raised, until its buyer changes it', async () => {
    const { id, items, grandTotal } = await basket();
    expect((await submit()).statusCode).toBe(200);
    await setLimit(grandTotal.amount * 10);
    expect(await readCart()).toMatchObject({ approvalStatus: 'pending', primaryCta: 'awaiting_approval', approvalLimit: null });
    expect(await refused(place())).toMatchObject({ code: ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED });

    await ok(call('member', 'PATCH', `/api/v1/cart/items/${items[0]!.id}`, { quantity: 2 }));
    expect(await readCart()).toMatchObject({ approvalStatus: 'not_required', primaryCta: 'checkout' });
    const placed = await place();
    expect(placed.statusCode, placed.body).toBe(201);
    expect(asked(id)).toBe(1);
  });

  describe('what the system changes in an approved cart', () => {
    const refreshPrices = (cartId: string) =>
      (h.container.cradle as unknown as { cartPlacementApplyPort: CartPlacementApplyPort }).cartPlacementApplyPort.refreshLinePrices({
        cartId,
        organizationId: org.organizationId,
      });
    /** Submitted while its line is stored at `change` more than it costs now; `net` is what it costs now. */
    async function submittedAtAnOldPrice(change = 1): Promise<{ id: string; net: number }> {
      const { id, grandTotal } = await basket();
      await sql(`update "cart_items" set "unit_price" = "unit_price" + ? where "cart_id" = ?`, [change, id]);
      expect((await submit()).statusCode).toBe(200);
      return { id, net: grandTotal.amount };
    }
    async function approvedAtAnOldPrice(change = 1): Promise<{ id: string; net: number }> {
      const { id, net } = await submittedAtAnOldPrice(change);
      await approve(id);
      return { id, net };
    }

    it('asks nobody again when the limit covers the cart as it is now', async () => {
      const { id, net } = await approvedAtAnOldPrice();
      await setLimit(net);
      await refreshPrices(id);
      expect(await stored(id)).toEqual({ status: 'active', approval: 'not_required' });
      expect(await history(id, 'approval_resubmission_required')).toEqual([]);
      expect(await history(id, 'approval_policy_reset')).toEqual([
        {
          actor: 'system',
          from: 'approved',
          to: 'not_required',
          metadata: { cause: 'prices_updated', limit: net.toFixed(2), amount: net.toFixed(2), currency: 'PLN' },
        },
      ]);
      expect(asked(id)).toBe(1);
      expect(await readCart()).toMatchObject({ primaryCta: 'checkout' });
      expect((await place()).statusCode).toBe(201);
    });

    it('sends it back to its approver when the limit does not', async () => {
      const { id, net } = await approvedAtAnOldPrice();
      await setLimit(net - 0.01);
      await refreshPrices(id);
      expect(await stored(id)).toEqual({ status: 'active', approval: 'pending' });
      expect(asked(id)).toBe(2);
    });

    it.each([
      ['a limit between a lower stored price and the price now', -1, -0.5, 'pending'],
      ['a limit between a higher stored price and the price now', 1, 0.5, 'not_required'],
    ] as const)('is judged at the price now, not at the stored one: %s', async (_what, change, over, approval) => {
      const { id, net } = await approvedAtAnOldPrice(change);
      await setLimit(net + over);
      await refreshPrices(id);
      expect(await stored(id)).toEqual({ status: 'active', approval });
      expect(asked(id)).toBe(approval === 'pending' ? 2 : 1);
      expect(await sql(`select "unit_price"::numeric(14,2)::text as "price" from "cart_items" where "cart_id" = ?`, [id])).toEqual([
        { price: net.toFixed(2) },
      ]);
    });

    it('a cart approved after it was read is valued as an approved one', async () => {
      const { id, net } = await submittedAtAnOldPrice();
      await setLimit(net);
      const service = (h.container.cradle as unknown as { cartApprovalLimitService: CartApprovalLimitService }).cartApprovalLimitService;
      const valuationOf = service.valuationOf.bind(service);
      const valued = vi.spyOn(service, 'valuationOf').mockImplementationOnce(async (...args) => {
        const valuation = await valuationOf(...args);
        expect(valuation).toEqual({ contents: null, automatic: null });
        await approve(id);
        return valuation;
      });
      await refreshPrices(id);
      expect(valued).toHaveBeenCalledTimes(2);
      valued.mockRestore();
      expect(await stored(id)).toEqual({ status: 'active', approval: 'not_required' });
      expect(await history(id, 'approval_policy_reset')).toHaveLength(1);
      expect(asked(id)).toBe(1);
    });

    it('a dropped coupon follows the same rule', async () => {
      const { id, grandTotal } = await basket();
      await ok(call('member', 'POST', '/api/v1/cart/coupon', { code: CODE }));
      expect((await submit()).statusCode).toBe(200);
      await approve(id);
      await setLimit(grandTotal.amount);
      await expireCoupon();
      expect(await readCart()).toMatchObject({ approvalStatus: 'not_required', primaryCta: 'checkout' });
      expect(asked(id)).toBe(1);
    });

    async function approvedWithCoupon(): Promise<{ id: string; net: number }> {
      const { id, grandTotal } = await basket();
      await ok(call('member', 'POST', '/api/v1/cart/coupon', { code: CODE }));
      expect((await submit()).statusCode).toBe(200);
      await approve(id);
      return { id, net: grandTotal.amount };
    }

    it('a coupon that stopped counting before the order: the limit covers the cart, and the buyer orders at the new total', async () => {
      const { id, net } = await approvedWithCoupon();
      await setLimit(net);
      await expireCoupon();
      const refusal = await refused(place());
      expect(refusal).toMatchObject({
        status: 409,
        code: ERROR_CODES.ORDER_COUPON_REMOVED,
        details: { couponCode: CODE, reason: 'expired', cartId: id },
      });
      expect(await stored(id)).toEqual({ status: 'active', approval: 'not_required' });

      const placed = await place();
      expect(placed.statusCode, placed.body).toBe(201);
      const { total } = refusal.details as { total: string };
      expect(
        await sql(`select "total"::numeric(14,2)::text as "total" from "orders" where "id" = (select "completed_order_id" from "carts" where "id" = ?)`, [id]),
      ).toEqual([{ total: Number(total).toFixed(2) }]);
      expect(await history(id, 'approval_auto_granted')).toHaveLength(1);
      expect(asked(id)).toBe(1);
    });

    it('a coupon that stopped counting before the order: above the limit the cart goes back to its approver', async () => {
      const { id, net } = await approvedWithCoupon();
      await setLimit(net - 0.01);
      await expireCoupon();
      expect(await refused(place())).toMatchObject({
        status: 409,
        code: ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED,
        details: { code: 'cart_approval_coupon_dropped', approvalStatus: 'pending' },
      });
      expect(await stored(id)).toEqual({ status: 'active', approval: 'pending' });
      expect(asked(id)).toBe(2);
    });
  });

  describe('the value of a cart against the limit', () => {
    const limits = () =>
      (h.container.cradle as unknown as { cartApprovalLimitService: CartApprovalLimitService }).cartApprovalLimitService;
    afterEach(() => {
      vi.restoreAllMocks();
    });
    async function approvedWithExpiredCoupon(): Promise<{ id: string; net: number }> {
      const { id, grandTotal } = await basket();
      await ok(call('member', 'POST', '/api/v1/cart/coupon', { code: CODE }));
      expect((await submit()).statusCode).toBe(200);
      await approve(id);
      await expireCoupon();
      return { id, net: grandTotal.amount };
    }

    it('is worked out again for a cart that changed after it was valued', async () => {
      const { id, net } = await approvedWithExpiredCoupon();
      await setLimit(net);
      const service = limits();
      const valuationOf = service.valuationOf.bind(service);
      const valued = vi.spyOn(service, 'valuationOf').mockImplementationOnce(async (...args) => {
        const valuation = await valuationOf(...args);
        expect(valuation.automatic).toMatchObject({ amount: net.toFixed(2) });
        await sql(`update "cart_items" set "quantity" = 2 where "cart_id" = ?`, [id]);
        return valuation;
      });
      // Two pieces are above the limit, whatever one piece was.
      expect(await readCart()).toMatchObject({ approvalStatus: 'pending', couponDroppedThisRead: { code: CODE } });
      expect(valued).toHaveBeenCalledTimes(2);
      expect(await history(id, 'approval_policy_reset')).toEqual([]);
      expect(await history(id, 'approval_resubmission_required')).toHaveLength(1);
      expect(asked(id)).toBe(2);
    });

    it('that cannot be worked out changes no cart and asks no approver', async () => {
      const { id, net } = await approvedWithExpiredCoupon();
      await setLimit(net);
      const failing = vi.spyOn(limits(), 'approvalWithin').mockRejectedValue(new Error('taxes do not answer'));
      expect(await readCart()).toMatchObject({ approvalStatus: 'approved', couponDroppedThisRead: null });
      expect(await stored(id)).toEqual({ status: 'active', approval: 'approved' });
      expect(asked(id)).toBe(1);

      failing.mockRestore();
      expect(await readCart()).toMatchObject({
        approvalStatus: 'not_required',
        primaryCta: 'checkout',
        couponDroppedThisRead: { code: CODE },
      });
      expect(asked(id)).toBe(1);
    });

    it('that cannot be worked out sends no cart for approval', async () => {
      const { id, grandTotal } = await basket();
      await setLimit(grandTotal.amount);
      vi.spyOn(limits(), 'approvalWithin').mockRejectedValue(new Error('taxes do not answer'));
      // The cart is still read.
      expect(await readCart()).toMatchObject({ primaryCta: 'submit_for_approval' });
      expect((await submit()).statusCode).toBeGreaterThanOrEqual(500);
      expect(await stored(id)).toEqual({ status: 'active', approval: 'not_required' });
      expect(asked(id)).toBe(0);
    });
  });

  it('a member whose role orders without approval is told of no limit and leaves no automatic approval', async () => {
    const { id, grandTotal } = await basket('trusted');
    await setLimit(grandTotal.amount);
    expect(await readCart('trusted')).toMatchObject({ primaryCta: 'checkout', approvalLimit: null });
    const placed = await place('trusted');
    expect(placed.statusCode, placed.body).toBe(201);
    expect(await history(id, 'approval_auto_granted')).toEqual([]);
  });

  it('an approved cart within the limit is ordered on its approval', async () => {
    const { id, grandTotal } = await basket();
    expect((await submit()).statusCode).toBe(200);
    await approve(id);
    await setLimit(grandTotal.amount);
    expect((await place()).statusCode).toBe(201);
    expect(await history(id, 'approval_auto_granted')).toEqual([]);
  });
});
