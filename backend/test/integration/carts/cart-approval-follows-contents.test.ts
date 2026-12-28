import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import type { CartPlacementApplyPort } from '../../../../packages/modules/carts/src/ports/index.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { addOrganizationChannels } from '../../helpers/sales-channel-access.js';
import { requireCartApprovalForMembers } from '../../helpers/cart-approval-roles.js';
import { emptyCustomerBasket } from '../../helpers/customer-basket.js';
import { cartWritePortOf } from '../../helpers/orders-neighbour-ports.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { ADMIN as OPERATOR, makeAddress, makeOrganization, setSetting } from '../related_payers/fixtures.js';

/**
 * An organization cart's approval follows its contents: an approval covers the
 * lines and the payer it was given for, and nothing else.
 *
 * Every path by which the buyer replaces or merges a basket's lines withdraws the
 * approval, and the buyer sends the basket again (issue #3633); a price
 * the system brings up to date returns it to the approver at once. A line edit does the same
 * (`cart-approval-pending-edit.test.ts`): the lines a reorder or an accepted
 * quote seeds, and the guest lines merged in at sign-in. Placement then orders
 * an approved basket only while its lines and its payer are those approved; a
 * basket whose contents moved under a stored `approved` is refused as one that
 * awaits approval, and nothing is written.
 *
 * Every assertion about a write reads the stored row.
 */

const CHANNEL = { 'x-sales-channel': 'pl_retail' };

interface Actor {
  id: string;
  cookie: string;
}

describe('carts — an approved cart is approved no longer when its contents change', () => {
  let h: BackendServerHandle;
  const mailer = new InMemoryMailer();
  const RUN = randomUUID().slice(0, 8);
  const ORG = randomUUID();
  const OTHER_ORG = randomUUID();
  const MEMBER: Actor = { id: randomUUID(), cookie: `stub-approval-contents-member-${RUN}` };
  const ADMIN: Actor = { id: randomUUID(), cookie: `stub-approval-contents-admin-${RUN}` };
  let channelId: string;
  let addressId: string;
  /** The stock this file draws on, put back in `afterAll`: the database is shared. */
  let savedStock: Array<{ id: string; on_hand: number; reserved: number }> = [];

  function call(actor: Actor, method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: { b2b_session: actor.cookie },
      headers: { ...CHANNEL, 'accept-language': 'en', ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  }

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    const em = h.em();
    channelId = (await em.findOneOrFail(SalesChannel, { code: 'pl_retail' })).id;
    for (const [id, suffix] of [
      [ORG, 'A'],
      [OTHER_ORG, 'B'],
    ] as const) {
      em.create(Organization, {
        id,
        name: `Approval contents ${suffix} ${RUN}`,
        taxId: `PL77${suffix}${id.replace(/\D/g, '').slice(0, 7).padEnd(7, '0')}`,
        status: 'active',
        vatStatus: 'vat_payer',
        registeredAddress: { street: 'ul. Zgody 3', city: 'Warszawa', postalCode: '00-773', country: 'PL' },
      });
    }
    await em.flush();
    await requireCartApprovalForMembers(em, ORG);
    // Choosing a payer is no member default; granted before the first request reads the role.
    await em.execute(
      `update "organization_roles" set "permissions" = array_append("permissions", 'related_payers.order_with_payer')
        where "organization_id" = ? and "kind" = 'member'`,
      [ORG],
    );
    const accounts = [
      { ...MEMBER, role: 'member' as const, label: 'member' },
      { ...ADMIN, role: 'administrator' as const, label: 'admin' },
    ];
    for (const account of accounts) {
      em.create(CustomerAccount, {
        id: account.id,
        organizationId: ORG,
        email: `approval-contents-${account.label}-${RUN}@example.com`,
        passwordHash: 'not-a-real-hash',
        firstName: 'Approval',
        lastName: account.label,
        organizationRoleId: await predefinedRoleIdOf(em, ORG, account.role),
        emailVerifiedAt: new Date(),
      });
    }
    await em.flush();
    await addOrganizationChannels(h, ORG, ['pl_retail']);
    for (const account of accounts) {
      CUSTOMER_COOKIES[account.cookie] = { customerAccountId: account.id, organizationId: ORG };
    }
    const address = await call(ADMIN, 'POST', '/api/v1/organizations/mine/addresses', {
      kind: 'delivery',
      recipientName: 'Approval contents',
      street: 'ul. Odbioru 3',
      city: 'Warszawa',
      postalCode: '00-773',
      country: 'PL',
      isDefault: true,
    });
    expect(address.statusCode, address.body).toBe(201);
    addressId = (address.json() as { data: { id: string } }).data.id;

    const connection = h.em().getConnection();
    savedStock = await connection.execute(
      `select "id", "on_hand", "reserved" from "stock_levels" where "product_id" in (?, ?)`,
      [SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID],
    );
    await connection.execute(`update "stock_levels" set "on_hand" = 100000 where "product_id" in (?, ?)`, [
      SEED_PRODUCT_101_ID,
      SEED_PRODUCT_102_ID,
    ]);
  }, 60_000);

  afterAll(async () => {
    const connection = h.em().getConnection();
    for (const row of savedStock) {
      await connection.execute(`update "stock_levels" set "on_hand" = ?, "reserved" = ? where "id" = ?`, [
        row.on_hand,
        row.reserved,
        row.id,
      ]);
    }
    for (const actor of [MEMBER, ADMIN]) delete CUSTOMER_COOKIES[actor.cookie];
    await teardownBackendServer(h);
  });

  const basketCtx = () => ({ customerAccountId: MEMBER.id, organizationId: ORG, salesChannelId: channelId });

  /** A fresh member basket holding one line, submitted and approved by the administrator. */
  async function approvedBasket(beforeSubmit?: (cartId: string) => Promise<void>): Promise<string> {
    await emptyCustomerBasket(h, { customerAccountId: MEMBER.id, salesChannelId: channelId });
    const add = await call(MEMBER, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(add.statusCode, add.body).toBe(200);
    const read = await call(MEMBER, 'GET', '/api/v1/cart');
    expect(read.statusCode, read.body).toBe(200);
    const cartId = (read.json() as { data: { id: string } }).data.id;
    await beforeSubmit?.(cartId);
    const submit = await call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval');
    expect(submit.statusCode, submit.body).toBe(200);
    const approve = await call(ADMIN, 'POST', `/api/v1/organization/carts/${cartId}/approve`, {});
    expect(approve.statusCode, approve.body).toBe(200);
    expect((await stored(cartId)).approval_status).toBe('approved');
    return cartId;
  }

  async function stored(cartId: string): Promise<{ status: string; approval_status: string; lines: number }> {
    const rows = (await h
      .em()
      .getConnection()
      .execute(
        `select c."status", c."approval_status",
                (select count(*)::int from "cart_items" i where i."cart_id" = c."id") as "lines"
           from "carts" c where c."id" = ?`,
        [cartId],
      )) as Array<{ status: string; approval_status: string; lines: number }>;
    expect(rows, `cart ${cartId} is stored`).toHaveLength(1);
    return rows[0]!;
  }

  async function resubmissions(cartId: string): Promise<Array<{ from_state: string; to_state: string }>> {
    return (await h
      .em()
      .getConnection()
      .execute(
        `select "from_state", "to_state" from "cart_audit_entries"
          where "cart_id" = ? and "action" = 'approval_resubmission_required'
          order by "occurred_at", "id"`,
        [cartId],
      )) as Array<{ from_state: string; to_state: string }>;
  }

  /** The platform audit log's entries of the re-arm. */
  async function rearmEntries(cartId: string): Promise<Array<Record<string, unknown>>> {
    return h
      .em()
      .getConnection()
      .execute(
        `select "state_before", "state_after", "actor_customer_account_id" from "audit_log_entries"
          where "object_id" = ? and "action" = 'cart.approval_resubmission_required'`,
        [cartId],
      );
  }

  async function payerOf(cartId: string): Promise<string | null> {
    const [row] = (await h
      .em()
      .getConnection()
      .execute(`select "buying_for_organization_id" as "payer" from "carts" where "id" = ?`, [cartId])) as Array<{
      payer: string | null;
    }>;
    return row!.payer;
  }

  /**
   * Per audit entry of a re-arm, oldest first: whether the transaction that wrote it (`xmin`) also
   * wrote a cart history row of the re-arm, and the cart row as it now stands.
   */
  async function rearmTransactions(cartId: string): Promise<Array<{ with_history: boolean; with_cart: boolean }>> {
    return h
      .em()
      .getConnection()
      .execute(
        `select exists (select 1 from "cart_audit_entries" c
                         where c."cart_id" = ? and c."action" = 'approval_resubmission_required'
                           and c.xmin = a.xmin) as "with_history",
                exists (select 1 from "carts" c where c."id" = ? and c.xmin = a.xmin) as "with_cart"
           from "audit_log_entries" a
          where a."object_id" = ? and a."action" = 'cart.approval_resubmission_required'
          order by a."acted_at", a."id"`,
        [cartId, cartId, cartId],
      );
  }

  async function linePrices(cartId: string): Promise<number[]> {
    const rows = (await h
      .em()
      .getConnection()
      .execute(`select "unit_price" from "cart_items" where "cart_id" = ?`, [cartId])) as Array<{ unit_price: string }>;
    return rows.map((row) => Number(row.unit_price));
  }

  async function orderCount(): Promise<number> {
    const rows = (await h
      .em()
      .getConnection()
      .execute(`select count(*)::int as "n" from "orders" where "organization_id" = ?`, [ORG])) as Array<{
      n: number;
    }>;
    return rows[0]!.n;
  }

  /** The approval requests e-mailed about a cart: the first submission's, and one per return. */
  const asked = (cartId: string): number =>
    mailer.sent.filter((m) => m.meta?.['cartId'] === cartId && m.meta['kind'] === 'cart_approval_requested').length;

  const pricesOf = (server: BackendServerHandle) =>
    (server.container.cradle as unknown as { cartPlacementApplyPort: CartPlacementApplyPort }).cartPlacementApplyPort;

  async function answered(actor: Actor, url: string): Promise<unknown> {
    const res = await call(actor, 'GET', url);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: unknown }).data;
  }

  function place() {
    return call(MEMBER, 'POST', '/api/v1/orders', {
      deliveryAddressId: addressId,
      billingAddressId: addressId,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    });
  }

  async function expectRefusedAsNotApproved(cartId: string): Promise<void> {
    const before = await orderCount();
    const res = await place();
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED);
    expect(await orderCount()).toBe(before);
    expect((await stored(cartId)).status).toBe('active');
  }

  it.each([
    ['one product', '/api/v1/cart/items', { productId: SEED_PRODUCT_102_ID, quantity: 2 }],
    [
      'a set',
      '/api/v1/cart/items/batch',
      { lines: [{ productId: SEED_PRODUCT_102_ID, quantity: 2 }, { productId: SEED_PRODUCT_101_ID, quantity: 1 }] },
    ],
  ])('an approved cart must be sent for approval again when %s is added, once, and the answer says why', async (_, url, payload) => {
    const cartId = await approvedBasket();
    const add = await call(MEMBER, 'POST', url, payload);
    expect(add.statusCode, add.body).toBe(200);
    expect((add.json() as { data: unknown }).data).toMatchObject({
      approvalStatus: 'not_required',
      primaryCta: 'submit_for_approval',
      approvalReturn: { cause: 'cart_changed' },
    });
    expect(await stored(cartId)).toMatchObject({ status: 'active', approval_status: 'not_required', lines: 2 });
    expect(await resubmissions(cartId)).toEqual([{ from_state: 'approved', to_state: 'not_required' }]);
    await expectRefusedAsNotApproved(cartId);
  });

  it('a set that is refused leaves the approval as it is', async () => {
    const cartId = await approvedBasket();
    const add = await call(MEMBER, 'POST', '/api/v1/cart/items/batch', {
      lines: [{ productId: SEED_PRODUCT_102_ID, quantity: 2 }, { productId: randomUUID(), quantity: 1 }],
    });
    expect(add.statusCode, add.body).toBe(404);
    expect(await stored(cartId)).toMatchObject({ approval_status: 'approved', lines: 1 });
    expect(await resubmissions(cartId)).toEqual([]);
  });

  it('an approved cart must be sent for approval again when a reorder replaces its lines', async () => {
    const cartId = await approvedBasket();
    await cartWritePortOf(h).replaceItemsForCustomer(basketCtx(), [
      { productId: SEED_PRODUCT_102_ID, quantity: 3, unitPrice: '10.00', currency: 'PLN' },
    ]);
    expect(await stored(cartId)).toMatchObject({ status: 'active', approval_status: 'not_required', lines: 1 });
    expect(await resubmissions(cartId)).toEqual([{ from_state: 'approved', to_state: 'not_required' }]);
  });

  it('an approved cart must be sent for approval again when an accepted quote replaces its lines', async () => {
    const cartId = await approvedBasket();
    await cartWritePortOf(h).replaceItemsForCustomer(
      basketCtx(),
      [{ productId: SEED_PRODUCT_101_ID, quantity: 4, unitPrice: '9.00', currency: 'PLN' }],
      { sourceQuoteRequestId: randomUUID() },
    );
    expect(await stored(cartId)).toMatchObject({ status: 'active', approval_status: 'not_required' });
    expect(await resubmissions(cartId)).toEqual([{ from_state: 'approved', to_state: 'not_required' }]);
  });

  it('an approved cart must be sent for approval again when guest lines are merged into it at sign-in', async () => {
    const cartId = await approvedBasket();
    const token = `anon-approval-contents-${randomUUID()}`;
    const guest = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      cookies: { b2b_cart_anon: token },
      headers: { ...CHANNEL, 'content-type': 'application/json' },
      payload: { productId: SEED_PRODUCT_102_ID, quantity: 2 },
    });
    expect(guest.statusCode, guest.body).toBe(200);

    const outcome = await h.cartService()!.mergeAnonymousIntoCustomer(token, basketCtx() as never);
    expect(outcome).toMatchObject({ outcome: 'merged', destinationCartId: cartId });
    expect(await stored(cartId)).toMatchObject({ status: 'active', approval_status: 'not_required', lines: 2 });
    expect(await resubmissions(cartId)).toEqual([{ from_state: 'approved', to_state: 'not_required' }]);
  });

  it('an approved cart must be sent again when its payer is chosen, and when that choice is reset', async () => {
    await setSetting(h, 'related_payers.enabled', true);
    const payerId = await makeOrganization(h.em(), 'Approval contents payer');
    await makeAddress(h.em(), payerId, 'billing');
    const link = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${ORG}/related-payers`,
      cookies: OPERATOR,
      payload: { payerOrganizationId: payerId },
    });
    expect(link.statusCode, link.body).toBe(201);
    const linkId = (link.json() as { data: { id: string } }).data.id;
    const cartId = await approvedBasket();

    const choose = await call(MEMBER, 'PUT', '/api/v1/cart/buying-for', { payerOrganizationId: payerId });
    expect(choose.statusCode, choose.body).toBe(200);
    expect(await stored(cartId)).toMatchObject({ status: 'active', approval_status: 'not_required', lines: 1 });
    expect(await payerOf(cartId)).toBe(payerId);
    expect(await rearmTransactions(cartId)).toEqual([{ with_history: true, with_cart: true }]);

    const submit = await call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval');
    expect(submit.statusCode, submit.body).toBe(200);
    const approve = await call(ADMIN, 'POST', `/api/v1/organization/carts/${cartId}/approve`, {});
    expect(approve.statusCode, approve.body).toBe(200);
    const revoke = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/related-payers/links/${linkId}/revoke`,
      cookies: OPERATOR,
      payload: {},
    });
    expect(revoke.statusCode, revoke.body).toBe(200);

    // The buyer's next cart read finds the payer no longer usable and resets it.
    const read = await call(MEMBER, 'GET', '/api/v1/cart');
    expect(read.statusCode, read.body).toBe(200);
    expect(await stored(cartId)).toMatchObject({ status: 'active', approval_status: 'not_required', lines: 1 });
    expect(await payerOf(cartId)).toBeNull();
    expect((read.json() as { data: unknown }).data).toMatchObject({
      primaryCta: 'submit_for_approval',
      approvalReturn: { cause: 'cart_changed' },
      buyingForReset: { reason: 'link_not_usable' },
    });
    expect(asked(cartId)).toBe(2);
    expect(await resubmissions(cartId)).toEqual([
      { from_state: 'approved', to_state: 'not_required' },
      { from_state: 'approved', to_state: 'not_required' },
    ]);
    const entry = {
      state_before: { state: 'approved' },
      state_after: { state: 'not_required' },
      actor_customer_account_id: MEMBER.id,
    };
    expect(await rearmEntries(cartId)).toEqual([entry, entry]);
    expect((await rearmTransactions(cartId)).at(-1)).toEqual({ with_history: true, with_cart: true });
  });

  it('placement refuses an approved basket whose lines differ from those approved, writing nothing', async () => {
    const cartId = await approvedBasket();
    await h
      .em()
      .getConnection()
      .execute(`update "cart_items" set "quantity" = "quantity" + 2 where "cart_id" = ?`, [cartId]);
    await expectRefusedAsNotApproved(cartId);
  });

  it('placement refuses an approved basket whose payer differs from the one approved, writing nothing', async () => {
    const cartId = await approvedBasket();
    await h
      .em()
      .getConnection()
      .execute(
        `update "carts" set "buying_for_organization_id" = ?, "buying_for_terms" = 'buyer' where "id" = ?`,
        [OTHER_ORG, cartId],
      );
    await expectRefusedAsNotApproved(cartId);
  });

  it('a price refreshed after a refused placement stays, with the re-arm and one entry, while the order leaves nothing', async () => {
    let current = 0;
    // The basket is submitted and approved at a price that is not the current one.
    const cartId = await approvedBasket(async (id) => {
      [current] = (await linePrices(id)) as [number];
      await h
        .em()
        .getConnection()
        .execute(`update "cart_items" set "unit_price" = "unit_price" + 1 where "cart_id" = ?`, [id]);
    });
    expect(await linePrices(cartId)).toEqual([current + 1]);
    const before = await orderCount();

    const refused = await place();
    expect(refused.statusCode, refused.body).toBe(409);
    expect((refused.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.CART_PRICE_CHANGED);

    expect(await orderCount()).toBe(before);
    expect(await linePrices(cartId)).toEqual([current]);
    expect(await stored(cartId)).toMatchObject({ status: 'active', approval_status: 'pending', lines: 1 });
    expect(await resubmissions(cartId)).toEqual([{ from_state: 'approved', to_state: 'pending' }]);
    expect(await rearmEntries(cartId)).toEqual([
      {
        state_before: { state: 'approved' },
        state_after: { state: 'pending' },
        actor_customer_account_id: MEMBER.id,
      },
    ]);
    // The buyer and the approver are told why, and the approver is asked again once.
    const why = { approvalStatus: 'pending', approvalReturn: { cause: 'prices_updated', returnedAt: expect.any(String) as string } };
    expect(await answered(MEMBER, '/api/v1/cart')).toMatchObject(why);
    expect(await answered(ADMIN, `/api/v1/organization/carts/${cartId}`)).toMatchObject(why);
    expect(asked(cartId)).toBe(2);
    // A second refresh finds every price as it is: nothing moves and nobody is asked.
    await pricesOf(h).refreshLinePrices({ cartId, organizationId: ORG });
    expect(await stored(cartId)).toMatchObject({ approval_status: 'pending' });
    expect(asked(cartId)).toBe(2);
  });

  it('two orders refused at once over an old price ask the approver once', async () => {
    const cartId = await approvedBasket(async (id) => {
      await h.em().getConnection().execute(`update "cart_items" set "unit_price" = "unit_price" + 1 where "cart_id" = ?`, [id]);
    });
    const refresh = () => pricesOf(h).refreshLinePrices({ cartId, organizationId: ORG });
    await Promise.all([refresh(), refresh()]);
    expect(await stored(cartId)).toMatchObject({ approval_status: 'pending' });
    expect(await resubmissions(cartId)).toEqual([{ from_state: 'approved', to_state: 'pending' }]);
    expect(asked(cartId)).toBe(2);
  });

  it('a buyer who changes an approved cart is told the approval is gone, and sends it again when it is ready', async () => {
    const cartId = await approvedBasket();
    const add = await call(MEMBER, 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_102_ID, quantity: 1 });
    expect(add.statusCode, add.body).toBe(200);
    const withdrawn = {
      id: cartId,
      approvalStatus: 'not_required',
      primaryCta: 'submit_for_approval',
      approvalReturn: { cause: 'cart_changed', returnedAt: expect.any(String) as string },
    };
    // The answer to the change says it, for the page it was made on, and so does the cart.
    expect((add.json() as { data: unknown }).data).toMatchObject(withdrawn);
    expect(await answered(MEMBER, '/api/v1/cart')).toMatchObject(withdrawn);
    expect(await answered(ADMIN, `/api/v1/organization/carts/${cartId}`)).toMatchObject({
      approvalStatus: 'not_required',
      approvalReturn: { cause: 'cart_changed' },
    });
    expect(asked(cartId)).toBe(1);

    // An order from another tab is refused, and changes nothing.
    const order = await place();
    expect(order.statusCode, order.body).toBe(409);
    expect((order.json() as { error: unknown }).error).toMatchObject({
      code: ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED,
      details: { code: 'cart_approval_not_submitted' },
    });

    const submit = await call(MEMBER, 'POST', '/api/v1/cart/submit-for-approval');
    expect(submit.statusCode, submit.body).toBe(200);
    expect(asked(cartId)).toBe(2);
    expect(await answered(MEMBER, '/api/v1/cart')).toMatchObject({ approvalStatus: 'pending', approvalReturn: null });
  });

  it('a quantity saved as it was leaves an approved cart approved', async () => {
    const cartId = await approvedBasket();
    const { items } = (await answered(MEMBER, '/api/v1/cart')) as { items: Array<{ id: string; quantity: number }> };
    const same = await call(MEMBER, 'PATCH', `/api/v1/cart/items/${items[0]!.id}`, { quantity: items[0]!.quantity });
    expect(same.statusCode, same.body).toBe(200);
    expect(await stored(cartId)).toMatchObject({ approval_status: 'approved' });
  });

  it('a basket outside approval is replaced by a reorder with no re-arm recorded', async () => {
    const cartId = await approvedBasket();
    const seed = [{ productId: SEED_PRODUCT_102_ID, quantity: 2, unitPrice: '10.00', currency: 'PLN' }];
    // approved → not_required, and then nothing left to re-arm.
    for (let i = 0; i < 3; i += 1) await cartWritePortOf(h).replaceItemsForCustomer(basketCtx(), seed);
    expect(await stored(cartId)).toMatchObject({ approval_status: 'not_required', lines: 1 });
    expect(await resubmissions(cartId)).toHaveLength(1);
    expect(await rearmEntries(cartId)).toHaveLength(1);
  });

  it('placement orders an approved basket whose lines and payer are those approved', async () => {
    const cartId = await approvedBasket();
    const res = await place();
    expect(res.statusCode, res.body).toBe(201);
    expect((await stored(cartId)).status).toBe('completed');
  });
});
