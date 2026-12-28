import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomerAccountOrganizationChangedEvent } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CartCouponService } from '../../../../packages/modules/carts/dist/backend/services/cart-coupon-service.js';
import type { CartApprovalService } from '../../../../packages/modules/carts/src/backend/services/cart-approval-service.js';
import type { CartService } from '../../../../packages/modules/carts/src/backend/services/cart-service.js';
import type { CartPlacementApplyPort } from '../../../../packages/modules/carts/src/ports/index.js';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Cart, CartItem, CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { addOrganizationChannels } from '../../helpers/sales-channel-access.js';
import { requireCartApprovalForMembers } from '../../helpers/cart-approval-roles.js';
import { emptyCustomerBasket } from '../../helpers/customer-basket.js';
import { cartWritePortOf } from '../../helpers/orders-neighbour-ports.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { ADMIN as OPERATOR, makeAddress, makeOrganization, setSetting } from '../related_payers/fixtures.js';

/**
 * A cart's change and its approval are decided on the same locked cart.
 *
 * Another transaction holds the cart's row while the request runs, so the
 * request has read the cart as it was and stands at its write; what that
 * transaction then commits — an approval, an order — is what the write must be
 * decided on. A failure at the commit leaves neither the change nor the re-arm.
 */

const CHANNEL = { 'x-sales-channel': 'pl_retail' };
const CODE = 'LOCKED-CART';

interface Actor {
  id: string;
  cookie: string;
}

interface Stored {
  status: string;
  approval_status: string;
  applied_promotion_code: string | null;
  payer: string | null;
  products: string[];
}

describe('carts — a change and an approval that meet', () => {
  let h: BackendServerHandle;
  const RUN = randomUUID().slice(0, 8);
  const ORG = randomUUID();
  const MEMBER: Actor = { id: randomUUID(), cookie: `stub-cart-locked-member-${RUN}` };
  const ADMIN: Actor = { id: randomUUID(), cookie: `stub-cart-locked-admin-${RUN}` };
  let channelId: string;
  let payerId: string;

  const sql = <T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> =>
    h.em().getConnection().execute(query, params) as Promise<T[]>;

  function call(actor: Actor, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: { b2b_session: actor.cookie },
      headers: { ...CHANNEL, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    channelId = (await em.findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;
    em.create(Organization, {
      id: ORG,
      name: `Locked cart ${RUN}`,
      taxId: `PL78${ORG.replace(/\D/g, '').slice(0, 8).padEnd(8, '0')}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Zgody 4', city: 'Warszawa', postalCode: '00-774', country: 'PL' },
    });
    await em.flush();
    await requireCartApprovalForMembers(em, ORG);
    await em.execute(
      `update "organization_roles" set "permissions" = array_append("permissions", 'related_payers.order_with_payer')
        where "organization_id" = ? and "kind" = 'member'`,
      [ORG],
    );
    for (const [actor, role] of [
      [MEMBER, 'member'],
      [ADMIN, 'administrator'],
    ] as const) {
      em.create(CustomerAccount, {
        id: actor.id,
        organizationId: ORG,
        email: `cart-locked-${role}-${RUN}@example.com`,
        passwordHash: 'not-a-real-hash',
        firstName: 'Locked',
        lastName: role,
        organizationRoleId: await predefinedRoleIdOf(em, ORG, role),
        emailVerifiedAt: new Date(),
      });
      CUSTOMER_COOKIES[actor.cookie] = { customerAccountId: actor.id, organizationId: ORG };
    }
    await em.flush();
    await addOrganizationChannels(h, ORG, ['pl_retail']);

    await setSetting(h, 'related_payers.enabled', true);
    payerId = await makeOrganization(h.em(), 'Locked cart payer');
    await makeAddress(h.em(), payerId, 'billing');
    const link = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${ORG}/related-payers`,
      cookies: OPERATOR,
      payload: { payerOrganizationId: payerId },
    });
    expect(link.statusCode, link.body).toBe(201);
  }, 60_000);

  afterAll(async () => {
    for (const actor of [MEMBER, ADMIN]) delete CUSTOMER_COOKIES[actor.cookie];
    await teardownBackendServer(h);
  });

  /**
   * A fresh basket of the member with one line, in no approval. `coupon` names no promotion, so a
   * cart read drops it: a request that reads the cart view first is given a basket without one, or
   * it would stand at that write and not at its own.
   */
  async function basket(coupon: string | null = CODE): Promise<string> {
    await emptyCustomerBasket(h, { customerAccountId: MEMBER.id, salesChannelId: channelId });
    const add = await call(MEMBER, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(add.statusCode, add.body).toBe(200);
    const [cart] = await sql<{ id: string }>(
      `update "carts" set "applied_promotion_code" = ?, "version" = "version" + 1
        where "customer_account_id" = ? and "sales_channel_id" = ? and "status" = 'active' returning "id"::text`,
      [coupon, MEMBER.id, channelId],
    );
    return cart!.id;
  }

  async function submit(): Promise<void> {
    const res = await call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval');
    expect(res.statusCode, res.body).toBe(200);
  }

  const approve = (cartId: string) => call(ADMIN, 'POST', `/api/v1/organization/carts/${cartId}/approve`, {});

  async function stored(cartId: string): Promise<Stored> {
    const [row] = await sql<Stored>(
      `select c."status", c."approval_status", c."applied_promotion_code", c."buying_for_organization_id"::text as "payer",
              array(select i."product_id"::text from "cart_items" i where i."cart_id" = c."id") as "products"
         from "carts" c where c."id" = ?`,
      [cartId],
    );
    return row!;
  }

  const reArms = (cartId: string) =>
    sql<{ from: string; to: string }>(
      `select "from_state" as "from", "to_state" as "to" from "cart_audit_entries"
        where "cart_id" = ? and "action" = 'approval_resubmission_required' order by "occurred_at", "id"`,
      [cartId],
    );

  const reArmEntries = async (cartId: string): Promise<number> =>
    (
      await sql(
        `select 1 from "audit_log_entries" where "object_id" = ? and "action" = 'cart.approval_resubmission_required'`,
        [cartId],
      )
    ).length;

  /**
   * Runs `request` while another transaction holds the cart's row, waits until it stands at its
   * own lock or write, commits `meanwhile` there, and answers what the request then settled with.
   */
  async function meeting<T>(
    cartId: string,
    meanwhile: { sql: string; params?: unknown[] },
    request: () => Promise<T>,
  ): Promise<PromiseSettledResult<T>> {
    const other = h.em().fork();
    await other.begin();
    let settling: Promise<PromiseSettledResult<T>[]>;
    try {
      const [holder] = await other.execute<Array<{ pid: number }>>(
        `select pg_backend_pid() as "pid" from "carts" where "id" = ? for update`,
        [cartId],
      );
      let settled = false;
      settling = Promise.allSettled([request()]).then((results) => {
        settled = true;
        return results;
      });
      const deadline = Date.now() + 15_000;
      for (;;) {
        const [waiting] = await sql<{ n: number }>(
          `select count(*)::int as "n" from pg_stat_activity where ? = any(pg_blocking_pids(pid))`,
          [holder!.pid],
        );
        if (waiting!.n > 0) break;
        if (settled) throw new Error('the request never waited for the cart');
        if (Date.now() > deadline) throw new Error('the request did not reach the cart');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      await other.execute(meanwhile.sql, meanwhile.params ?? [cartId]);
      await other.commit();
    } catch (error) {
      if (other.isInTransaction()) await other.rollback();
      throw error;
    }
    return (await settling)[0]!;
  }

  const setApproval = (status: 'pending' | 'approved') => ({
    sql: `update "carts" set "approval_status" = '${status}', "submitted_for_approval_at" = now(), "version" = "version" + 1 where "id" = ?`,
  });
  /** An order closes the cart: it empties it and gives up a guest's token (`closeForOrder`). */
  const complete = {
    sql: `with "closed" as (
            update "carts" set "status" = 'completed', "anonymous_cart_token" = null, "version" = "version" + 1
             where "id" = ? returning "id"
          )
          delete from "cart_items" i using "closed" c where i."cart_id" = c."id"`,
  };

  const basketCtx = () => ({ customerAccountId: MEMBER.id, organizationId: ORG, salesChannelId: channelId });

  /** An HTTP answer that is no success is a failure here, as a port's throw is. */
  async function ok(answer: ReturnType<typeof call>): Promise<void> {
    const res = await answer;
    if (res.statusCode >= 400) {
      throw Object.assign(new Error(res.body), {
        statusCode: res.statusCode,
        code: (res.json() as { error?: { code?: string } }).error?.code,
      });
    }
  }

  /** Every change of a cart's contents that has no Command of its own, and how the stored cart shows it. */
  const CHANGES: Array<{
    name: string;
    coupon?: null;
    change: () => Promise<unknown>;
    shown: () => Partial<Stored>;
    before: Partial<Stored>;
  }> = [
    {
      name: 'a coupon removed',
      change: () => ok(call(MEMBER, 'DELETE', '/api/v1/cart/coupon')),
      before: { applied_promotion_code: CODE },
      shown: () => ({ applied_promotion_code: null }),
    },
    {
      name: 'a payer chosen',
      coupon: null,
      change: () => ok(call(MEMBER, 'PUT', '/api/v1/cart/buying-for', { payerOrganizationId: payerId })),
      before: { payer: null },
      shown: () => ({ payer: payerId }),
    },
    {
      name: 'lines replaced by a reorder',
      change: () =>
        cartWritePortOf(h).replaceItemsForCustomer(basketCtx(), [
          { productId: SEED_PRODUCT_102_ID, quantity: 1, unitPrice: '10.00', currency: 'PLN' },
        ]),
      before: { products: [SEED_PRODUCT_101_ID] },
      shown: () => ({ products: [SEED_PRODUCT_102_ID] }),
    },
  ];

  describe.each(CHANGES)('$name', ({ coupon, change, shown, before }) => {
    it.each([
      ['approved', 'not_required'],
      ['pending', 'not_required'],
    ] as const)('that meets a cart becoming %s takes it to %s, once', async (state, to) => {
      const cartId = await basket(coupon);
      const outcome = await meeting(cartId, setApproval(state), change);
      expect(outcome).toMatchObject({ status: 'fulfilled' });
      expect(await stored(cartId)).toMatchObject({ status: 'active', approval_status: to, ...shown() });
      expect(await reArms(cartId)).toEqual([{ from: state, to }]);
      expect(await reArmEntries(cartId)).toBe(1);
    });

    it('that meets an order placed from the cart is refused, with nothing written', async () => {
      const cartId = await basket(coupon);
      const outcome = await meeting(cartId, complete, change);
      expect(outcome).toMatchObject({ status: 'rejected', reason: { statusCode: 409, code: 'VERSION_CONFLICT' } });
      expect(await stored(cartId)).toMatchObject({ ...before, status: 'completed', products: [] });
      expect(await reArms(cartId)).toEqual([]);
    });

    it('that fails at its commit leaves the cart, its approval and its history as they were', async () => {
      const cartId = await basket(coupon);
      await submit();
      expect((await approve(cartId)).statusCode).toBe(200);
      // `CODE` names no promotion, so the approval took it off.
      if (coupon !== null) await sql(`update "carts" set "applied_promotion_code" = ? where "id" = ?`, [CODE, cartId]);
      // Raised when the transaction commits: everything the change writes has been written by then.
      const name = `cart_locked_${RUN}`;
      await sql(
        `create function "${name}"() returns trigger language plpgsql as $$ begin raise exception 'refused at commit'; end $$`,
      );
      await sql(
        `create constraint trigger "${name}" after insert on "cart_audit_entries" deferrable initially deferred
           for each row when (new."cart_id" = '${cartId}'::uuid) execute function "${name}"()`,
      );
      try {
        await expect(change()).rejects.toThrow();
      } finally {
        await sql(`drop trigger "${name}" on "cart_audit_entries"`);
        await sql(`drop function "${name}"()`);
      }
      expect(await stored(cartId)).toMatchObject({ status: 'active', approval_status: 'approved', ...before });
      expect(await reArms(cartId)).toEqual([]);
      expect(await reArmEntries(cartId)).toBe(0);
    });
  });

  describe('a price brought up to date', () => {
    const refresh = (cartId: string) => (h.container.cradle as unknown as { cartPlacementApplyPort: CartPlacementApplyPort }).cartPlacementApplyPort.refreshLinePrices({
        cartId,
        organizationId: ORG,
      });
    const price = async (cartId: string) =>
      Number((await sql<{ p: string }>(`select "unit_price" as "p" from "cart_items" where "cart_id" = ?`, [cartId]))[0]!.p);

    it('that meets an approval sends the cart back to its approver', async () => {
      const cartId = await basket();
      const current = await price(cartId);
      await sql(`update "cart_items" set "unit_price" = "unit_price" + 1 where "cart_id" = ?`, [cartId]);
      const outcome = await meeting(cartId, setApproval('approved'), () => refresh(cartId));
      expect(outcome).toMatchObject({ status: 'fulfilled' });
      expect(await price(cartId)).toBe(current);
      expect(await stored(cartId)).toMatchObject({ approval_status: 'pending' });
      expect(await reArms(cartId)).toEqual([{ from: 'approved', to: 'pending' }]);
    });

    it('that meets an order placed from the cart is skipped', async () => {
      const cartId = await basket();
      await sql(`update "cart_items" set "unit_price" = "unit_price" + 1 where "cart_id" = ?`, [cartId]);
      const outcome = await meeting(cartId, complete, () => refresh(cartId));
      expect(outcome).toMatchObject({ status: 'fulfilled' });
      expect(await stored(cartId)).toMatchObject({ status: 'completed', products: [] });
    });
  });

  describe('a line change that meets an order placed from the cart', () => {
    const openBaskets = () =>
      sql<{ id: string; products: string[] }>(
        `select c."id"::text, array(select i."product_id"::text from "cart_items" i where i."cart_id" = c."id") as "products"
           from "carts" c where c."customer_account_id" = ? and c."sales_channel_id" = ? and c."status" = 'active'`,
        [MEMBER.id, channelId],
      );

    it.each([
      ['a line', () => ok(call(MEMBER, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_102_ID, quantity: 1 }))],
      [
        'a batch',
        () =>
          h.container
            .resolve<CartService>('cartService')
            .addItems({ customer: basketCtx() }, [{ productId: SEED_PRODUCT_102_ID, quantity: 1 }], { onLineError: 'throw' }),
      ],
    ] as Array<[string, () => Promise<unknown>]>)('%s is added to the next cart', async (_name, add) => {
      const cartId = await basket();
      expect(await meeting(cartId, complete, add)).toMatchObject({ status: 'fulfilled' });
      expect(await stored(cartId)).toMatchObject({ status: 'completed', products: [] });
      const open = await openBaskets();
      expect(open).toEqual([{ id: expect.not.stringMatching(cartId), products: [SEED_PRODUCT_102_ID] }]);
    });

    it("a guest's line is added to a new cart under the same token", async () => {
      const service = h.container.resolve<CartService>('cartService');
      const guest = { anonymousToken: randomUUID(), anonymousSalesChannelId: channelId };
      const { cart } = await service.addItem(guest, { productId: SEED_PRODUCT_101_ID, quantity: 1 });
      expect(
        await meeting(cart.id, complete, () => service.addItem(guest, { productId: SEED_PRODUCT_102_ID, quantity: 1 })),
      ).toMatchObject({ status: 'fulfilled' });
      expect(
        await sql(
          `select c."status", c."anonymous_cart_token"::text as "token",
                  array(select i."product_id"::text from "cart_items" i where i."cart_id" = c."id") as "products"
             from "carts" c where c."id" = ? or c."anonymous_cart_token"::text = ? order by c."created_at"`,
          [cart.id, guest.anonymousToken],
        ),
      ).toEqual([
        { status: 'completed', token: null, products: [] },
        { status: 'active', token: guest.anonymousToken, products: [SEED_PRODUCT_102_ID] },
      ]);
    });

    it('a new quantity is refused, because the next cart does not hold the line', async () => {
      const cartId = await basket();
      const [line] = await sql<{ id: string }>(`select "id"::text from "cart_items" where "cart_id" = ?`, [cartId]);
      const outcome = await meeting(cartId, complete, () =>
        ok(call(MEMBER, 'PATCH', `/api/v1/cart/items/${line!.id}`, { quantity: 3 })),
      );
      expect(outcome).toMatchObject({ status: 'rejected', reason: { statusCode: 409, code: 'VERSION_CONFLICT' } });
      expect(await openBaskets()).toEqual([]);
    });
  });

  describe('a coupon a cart read drops', () => {
    /** `CODE` names no promotion, so the read drops it from an open cart. */
    const read = async (): Promise<unknown> => {
      const res = await call(MEMBER, 'GET', '/api/v1/cart');
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: { couponDroppedThisRead: unknown } }).data.couponDroppedThisRead;
    };
    /** The drop, by a read that saw the cart before `change` was committed. */
    async function dropAfter(cartId: string, change: string): Promise<unknown> {
      const em = h.em().fork();
      const coupons = new CartCouponService(h.em, {} as never, {} as never, {} as never, {} as never, {
        dropped: async () => ({ code: CODE, reason: 'invalid_code' }),
      });
      const [cart, items] = [await em.findOneOrFail(Cart, { id: cartId }), await em.find(CartItem, { cartId })];
      await sql(change, [cartId]);
      return (await coupons.reevaluateOnRead(cart, items)).dropped;
    }

    it('is dropped from an open cart', async () => {
      const cartId = await basket();
      expect(await read()).toEqual({ code: CODE, reason: 'invalid_code' });
      expect(await stored(cartId)).toMatchObject({ applied_promotion_code: null });
    });

    it('stays while an order is placed from the cart, and the read does not wait for it', async () => {
      const cartId = await basket();
      await h.em().fork().transactional(async (order) => {
        await order.execute(`select "id" from "carts" where "id" = ? for update`, [cartId]);
        expect(await read()).toBeNull();
      });
      expect(await stored(cartId)).toMatchObject({ applied_promotion_code: CODE });
    });

    it('stays on a cart an order was placed from', async () => {
      const cartId = await basket();
      expect(await dropAfter(cartId, `update "carts" set "status" = 'completed' where "id" = ?`)).toBeNull();
      expect(await stored(cartId)).toMatchObject({ status: 'completed', applied_promotion_code: CODE });
    });

    it('does not take another code with it', async () => {
      const cartId = await basket();
      expect(await dropAfter(cartId, `update "carts" set "applied_promotion_code" = 'OTHER' where "id" = ?`)).toBeNull();
      expect(await stored(cartId)).toMatchObject({ applied_promotion_code: 'OTHER' });
    });
  });

  describe('the submissions withdrawn when a member leaves', () => {
    /** Two submitted carts of the member; the second is one they left behind. */
    async function twoSubmitted(): Promise<[string, string]> {
      const first = await basket();
      await submit();
      const [second] = await sql<{ id: string }>(
        `insert into "carts" select (jsonb_populate_record(c, jsonb_build_object('id', gen_random_uuid(), 'status', 'abandoned'))).*
           from "carts" c where c."id" = ? returning "id"::text`,
        [first],
      );
      return [first, second!.id];
    }
    const withdraw = () =>
      withSystemScope('test: the subscriber', () =>
        h.container.resolve<CartApprovalService>('cartApprovalService').onMemberLeftOrganization({
          mode: 'move',
          fromOrganizationId: ORG,
          customerAccountId: MEMBER.id,
        } as unknown as CustomerAccountOrganizationChangedEvent),
      );
    const resets = async (cartId: string): Promise<number> =>
      (await sql(`select 1 from "cart_audit_entries" where "cart_id" = ? and "action" = 'approval_policy_reset'`, [cartId]))
        .length;

    it('a cart decided meanwhile is left as it was decided, and the others are withdrawn', async () => {
      const carts = await twoSubmitted();
      for (const [changed, other] of [carts, [carts[1], carts[0]]] as Array<[string, string]>) {
        await sql(`update "carts" set "approval_status" = 'pending' where "id" in (?, ?)`, [changed, other]);
        const before = [await resets(changed), await resets(other)];
        expect(await meeting(changed, setApproval('approved'), withdraw)).toMatchObject({ status: 'fulfilled' });
        expect(await stored(changed)).toMatchObject({ approval_status: 'approved' });
        expect(await stored(other)).toMatchObject({ approval_status: 'not_required' });
        expect([await resets(changed), await resets(other)]).toEqual([before[0], before[1]! + 1]);
      }
    });

    it('a cart that fails stays submitted, and the others are withdrawn', async () => {
      const carts = await twoSubmitted();
      const name = `cart_release_${RUN}`;
      for (const [failing, other] of [carts, [carts[1], carts[0]]] as Array<[string, string]>) {
        await sql(`update "carts" set "approval_status" = 'pending' where "id" in (?, ?)`, [failing, other]);
        await sql(
          `create function "${name}"() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$`,
        );
        await sql(
          `create trigger "${name}" before insert on "cart_audit_entries"
             for each row when (new."cart_id" = '${failing}'::uuid) execute function "${name}"()`,
        );
        try {
          await withdraw();
        } finally {
          await sql(`drop trigger "${name}" on "cart_audit_entries"`);
          await sql(`drop function "${name}"()`);
        }
        expect(await stored(failing)).toMatchObject({ approval_status: 'pending' });
        expect(await stored(other)).toMatchObject({ approval_status: 'not_required' });
      }
    });

    it('the submission of a cart left out is withdrawn when its buyer changes the cart', async () => {
      const cartId = await basket();
      await submit();
      await ok(call(MEMBER, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_102_ID, quantity: 1 }));
      expect(await stored(cartId)).toMatchObject({ approval_status: 'not_required' });
    });
  });

  it('an approval that meets a change withdrawing the submission is refused as not pending', async () => {
    const cartId = await basket();
    await submit();
    const outcome = await meeting(
      cartId,
      { sql: `update "carts" set "approval_status" = 'not_required', "submitted_for_approval_at" = null, "version" = "version" + 1 where "id" = ?` },
      () => ok(approve(cartId)),
    );
    expect(outcome).toMatchObject({ status: 'rejected', reason: { statusCode: 422, code: 'CART_APPROVAL_NOT_PENDING' } });
    expect(await stored(cartId)).toMatchObject({ approval_status: 'not_required' });
  });

  it('a submission that meets the removal of the last line is refused as empty', async () => {
    const cartId = await basket();
    const outcome = await meeting(cartId, { sql: `delete from "cart_items" where "cart_id" = ?` }, () =>
      ok(call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval')),
    );
    expect(outcome).toMatchObject({ status: 'rejected', reason: { statusCode: 422, code: 'CART_EMPTY' } });
    expect(await stored(cartId)).toMatchObject({ approval_status: 'not_required' });
  });

  it('a submission that meets a new quantity is judged again and submits the cart as it is', async () => {
    const cartId = await basket();
    const outcome = await meeting(cartId, { sql: `update "cart_items" set "quantity" = 2 where "cart_id" = ?` }, () =>
      ok(call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval')),
    );
    expect(outcome).toMatchObject({ status: 'fulfilled' });
    expect(await stored(cartId)).toMatchObject({ approval_status: 'pending' });
  });

  it('a submission that meets an order placed from the cart is refused', async () => {
    const cartId = await basket();
    const outcome = await meeting(cartId, complete, () => ok(call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval')));
    expect(outcome).toMatchObject({ status: 'rejected', reason: { statusCode: 409, code: 'VERSION_CONFLICT' } });
    expect(await stored(cartId)).toMatchObject({ status: 'completed', approval_status: 'not_required' });
  });
});
