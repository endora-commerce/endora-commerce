import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { requireCartApprovalForMembers } from '../../helpers/cart-approval-roles.js';
import { emptyCustomerBasket } from '../../helpers/customer-basket.js';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { addOrganizationChannels } from '../../helpers/sales-channel-access.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * A coupon that stops counting after the approval raises the amount to pay, so
 * the cart goes back to its approver (owner ruling of 2026-12-28): on the
 * buyer's next cart read, and on an order placed with no read in between. The
 * buyer and the approver are told why. A coupon that is already gone when the
 * approver decides comes off with the decision, so they are not asked twice. The
 * approver sees the amounts the buyer sees (issue #3634).
 */
const CHANNEL = { 'x-sales-channel': 'pl_retail' };

interface Actor {
  id: string;
  cookie: string;
}

describe('carts — an approved cart whose coupon stopped counting returns to its approver', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let addressId: string;
  const mailer = new InMemoryMailer();
  const RUN = randomUUID().slice(0, 8);
  const ORG = randomUUID();
  const PROMOTION = randomUUID();
  const CODE = `DROP${RUN}`.toUpperCase();
  const MEMBER: Actor = { id: randomUUID(), cookie: `stub-coupon-approval-member-${RUN}` };
  const ADMIN: Actor = { id: randomUUID(), cookie: `stub-coupon-approval-admin-${RUN}` };

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(query, params) as Promise<T[]>;

  function call(actor: Actor, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: { b2b_session: actor.cookie },
      headers: { ...CHANNEL, 'accept-language': 'en', ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  }
  async function ok<T>(res: ReturnType<typeof call>): Promise<T> {
    const answer = await res;
    expect(answer.statusCode, answer.body).toBeLessThan(300);
    return (answer.json() as { data: T }).data;
  }

  interface CartAnswer {
    id: string;
    approvalStatus: string;
    primaryCta: string;
    couponDroppedThisRead: unknown;
    approvalReturn: unknown;
  }
  /** The approval requests e-mailed about a cart, by message id. */
  const requested = (cartId: string) => {
    const messages = mailer.sent.filter((m) => m.meta?.['cartId'] === cartId && m.meta['kind'] === 'cart_approval_requested');
    expect(messages.map((m) => m.to)).toEqual(messages.map(() => `coupon-approval-administrator-${RUN}@example.com`));
    return messages.map((m) => m.messageId);
  };
  const readCart = () => ok<CartAnswer>(call(MEMBER, 'GET', '/api/v1/cart'));
  const approverSees = (cartId: string) =>
    ok<{ approvalStatus: string; approvalReturn: unknown }>(call(ADMIN, 'GET', `/api/v1/organization/carts/${cartId}`));
  const expire = () => sql(`update "promotions" set "valid_until" = '2020-01-01' where "id" = ?`, [PROMOTION]);
  const stored = async (cartId: string) =>
    (await sql(`select "approval_status" as "approval", "applied_promotion_code" as "code" from "carts" where "id" = ?`, [cartId]))[0];
  const history = (cartId: string) =>
    sql(
      `select "action", "actor_type" as "actor", "from_state" as "from", "to_state" as "to", "metadata"->>'reason' as "reason"
         from "cart_audit_entries" where "cart_id" = ? and "metadata"->>'code' = ? order by "occurred_at"`,
      [cartId, CODE],
    );
  const orders = async () => Number((await sql<{ n: string }>(`select count(*) as "n" from "orders" where "organization_id" = ?`, [ORG]))[0]!.n);
  const place = () =>
    call(MEMBER, 'POST', '/api/v1/orders', {
      deliveryAddressId: addressId,
      billingAddressId: addressId,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    });

  /** A basket of one line with the coupon on it, sent for approval. */
  async function pendingBasket(): Promise<string> {
    await sql(`update "promotions" set "valid_until" = null where "id" = ?`, [PROMOTION]);
    await emptyCustomerBasket(h, { customerAccountId: MEMBER.id, salesChannelId: channelId });
    await ok(call(MEMBER, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 }));
    await ok(call(MEMBER, 'POST', '/api/v1/cart/coupon', { code: CODE }));
    const { id } = await readCart();
    await ok(call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval'));
    expect(await stored(id)).toEqual({ approval: 'pending', code: CODE });
    return id;
  }
  async function approvedBasket(): Promise<string> {
    const id = await pendingBasket();
    await ok(call(ADMIN, 'POST', `/api/v1/organization/carts/${id}/approve`, {}));
    expect(await stored(id)).toEqual({ approval: 'approved', code: CODE });
    return id;
  }
  const returned = { cause: 'coupon_dropped', code: CODE, reason: 'expired', returnedAt: expect.any(String) as string };

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    const em = h.em();
    channelId = (await em.findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;
    em.create(Organization, {
      id: ORG,
      name: `Coupon approval ${RUN}`,
      taxId: `PL78${ORG.replace(/\D/g, '').slice(0, 8).padEnd(8, '0')}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Zgody 4', city: 'Warszawa', postalCode: '00-774', country: 'PL' },
    });
    await em.flush();
    await requireCartApprovalForMembers(em, ORG);
    for (const [actor, role] of [
      [MEMBER, 'member'],
      [ADMIN, 'administrator'],
    ] as const) {
      em.create(CustomerAccount, {
        id: actor.id,
        organizationId: ORG,
        email: `coupon-approval-${role}-${RUN}@example.com`,
        passwordHash: 'not-a-real-hash',
        firstName: 'Coupon',
        lastName: role,
        organizationRoleId: await predefinedRoleIdOf(em, ORG, role),
        emailVerifiedAt: new Date(),
      });
      CUSTOMER_COOKIES[actor.cookie] = { customerAccountId: actor.id, organizationId: ORG };
    }
    await em.flush();
    await addOrganizationChannels(h, ORG, ['pl_retail']);
    addressId = (
      await ok<{ id: string }>(
        call(ADMIN, 'POST', '/api/v1/organizations/mine/addresses', {
          kind: 'delivery',
          recipientName: 'Coupon approval',
          street: 'ul. Odbioru 4',
          city: 'Warszawa',
          postalCode: '00-774',
          country: 'PL',
          isDefault: true,
        }),
      )
    ).id;
    await sql(
      `insert into "promotions" ("id", "name", "code", "action_type", "action_config", "is_active", "created_at", "updated_at")
       values (?, ?, ?, 'percentage_off_cart', '{"percent": 10}', true, now(), now())`,
      [PROMOTION, `Dropped coupon ${RUN}`, CODE],
    );
    await h.salesChannels.membershipService.addToChannel(channelId, 'promotion', PROMOTION);
  }, 60_000);

  afterAll(async () => {
    for (const actor of [MEMBER, ADMIN]) delete CUSTOMER_COOKIES[actor.cookie];
    await sql(`update "promotions" set "is_active" = false where "id" = ?`, [PROMOTION]);
    await teardownBackendServer(h);
  });

  it('on the cart read that finds the coupon expired, and both are told why', async () => {
    const id = await approvedBasket();
    await expire();
    expect(await readCart()).toMatchObject({
      id,
      approvalStatus: 'pending',
      primaryCta: 'awaiting_approval',
      couponDroppedThisRead: { code: CODE, reason: 'expired' },
      approvalReturn: returned,
    });
    // The approver is asked again, in a message of its own.
    expect(new Set(requested(id)).size).toBe(2);
    // The next read has no drop to report and still says why the cart waits.
    expect(await readCart()).toMatchObject({ couponDroppedThisRead: null, approvalReturn: returned });
    expect(requested(id)).toHaveLength(2);
    expect(await approverSees(id)).toMatchObject({ approvalStatus: 'pending', approvalReturn: returned });
    expect(await stored(id)).toEqual({ approval: 'pending', code: null });
    expect(await history(id)).toEqual([
      { action: 'approval_resubmission_required', actor: 'system', from: 'approved', to: 'pending', reason: 'expired' },
    ]);
  });

  it('on an order placed with no cart read in between, which is refused', async () => {
    const id = await approvedBasket();
    await expire();
    const before = await orders();
    const refused = await place();
    expect(refused.statusCode, refused.body).toBe(409);
    expect((refused.json() as { error: unknown }).error).toMatchObject({
      code: ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED,
      details: { code: 'cart_approval_coupon_dropped', cartId: id, approvalStatus: 'pending' },
    });
    expect(await orders()).toBe(before);
    expect(await stored(id)).toEqual({ approval: 'pending', code: null });
    expect(await approverSees(id)).toMatchObject({ approvalReturn: returned });
    expect(new Set(requested(id)).size).toBe(2);
  });

  it('is ordered without the coupon once it is approved again', async () => {
    const id = await approvedBasket();
    await expire();
    await readCart();
    await ok(call(ADMIN, 'POST', `/api/v1/organization/carts/${id}/approve`, {}));
    expect(await readCart()).toMatchObject({ approvalStatus: 'approved', approvalReturn: null });
    const placed = await place();
    expect(placed.statusCode, placed.body).toBe(201);
  });

  it('is not asked about twice when the coupon expired before the decision', async () => {
    const id = await pendingBasket();
    await expire();
    await ok(call(ADMIN, 'POST', `/api/v1/organization/carts/${id}/approve`, {}));
    expect(await stored(id)).toEqual({ approval: 'approved', code: null });
    expect(await history(id)).toEqual([{ action: 'coupon_dropped', actor: 'system', from: null, to: null, reason: 'expired' }]);
    expect(await readCart()).toMatchObject({ approvalStatus: 'approved', couponDroppedThisRead: null });
  });

  it('withdraws a cart that still awaits its first decision, as any change of it does', async () => {
    const id = await pendingBasket();
    await expire();
    expect(await readCart()).toMatchObject({
      approvalStatus: 'not_required',
      primaryCta: 'submit_for_approval',
      couponDroppedThisRead: { code: CODE, reason: 'expired' },
    });
    expect(await stored(id)).toEqual({ approval: 'not_required', code: null });
    expect(requested(id)).toHaveLength(1);
  });

  it('stays approved while its coupon counts', async () => {
    const id = await approvedBasket();
    expect(await readCart()).toMatchObject({ approvalStatus: 'approved', couponDroppedThisRead: null, approvalReturn: null });
    const placed = await place();
    expect(placed.statusCode, placed.body).toBe(201);
    expect(await history(id)).toEqual([]);
  });

  it('shows the approver the coupon, the discount and the amount to pay that its buyer reads (issue #3634)', async () => {
    interface Amounts {
      subtotal?: { amount: number };
      total?: { amount: number };
      discount: { code: string | null; amount: number } | null;
      grandTotal: { amount: number };
      vat: { grandTotalGross: number };
    }
    const id = await pendingBasket();
    const buyer = await ok<Amounts>(call(MEMBER, 'GET', '/api/v1/cart'));
    const approver = await ok<Amounts>(call(ADMIN, 'GET', `/api/v1/organization/carts/${id}`));
    expect(buyer.discount).toMatchObject({ code: CODE });
    expect(buyer.discount!.amount).toBeGreaterThan(0);
    expect(approver.discount).toEqual(buyer.discount);
    expect(approver.grandTotal).toEqual(buyer.grandTotal);
    expect(approver.vat).toEqual(buyer.vat);
    // The lines' net before the discount, as before.
    expect(approver.total).toEqual(buyer.subtotal);
    expect(approver.vat.grandTotalGross).toBeLessThan(buyer.vat.grandTotalGross + buyer.discount!.amount);
  });

  it('shows the approver what the coupon and what a promotion without a code take off, as its buyer reads it (#4015)', async () => {
    const auto = randomUUID();
    await sql(
      `insert into "promotions" ("id", "name", "action_type", "action_config", "is_active", "created_at", "updated_at")
       values (?, ?, 'percentage_off_cart', '{"percent": 5}', true, now(), now())`,
      [auto, `Internal name ${RUN}`],
    );
    try {
      await h.salesChannels.membershipService.addToChannel(channelId, 'promotion', auto);
      type Applied = { appliedPromotions: Array<{ promotionId: string; code: string | null; amount: number }> };
      const id = await pendingBasket();
      const buyer = await ok<Applied>(call(MEMBER, 'GET', '/api/v1/cart'));
      const approver = await ok<Applied>(call(ADMIN, 'GET', `/api/v1/organization/carts/${id}`));
      const codes = new Map(approver.appliedPromotions.map((one) => [one.promotionId, one.code]));
      expect(codes.get(PROMOTION)).toBe(CODE);
      expect(codes.get(auto)).toBeNull();
      expect(approver.appliedPromotions).toEqual(buyer.appliedPromotions);
      expect(JSON.stringify(approver)).not.toMatch(/Internal name|Dropped coupon/);
    } finally {
      await sql(`update "promotions" set "is_active" = false where "id" = ?`, [auto]);
    }
  });

  it('is left alone by a read while another request holds it', async () => {
    const id = await approvedBasket();
    await expire();
    await h.em().fork().transactional(async (holder) => {
      await holder.execute(`select "id" from "carts" where "id" = ? for update`, [id]);
      expect(await readCart()).toMatchObject({ approvalStatus: 'approved', couponDroppedThisRead: null });
    });
    expect(await stored(id)).toEqual({ approval: 'approved', code: CODE });
    expect(requested(id)).toHaveLength(1);
  });
});
