import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { cartFullResponseSchema, type MembershipPort } from '@endora-commerce/contracts';
import type { CartService } from '../../../../packages/modules/carts/src/backend/services/cart-service.js';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';
import { seedCartOrganization, seedRoleGranting, type CartFixtureOrganization } from '../../helpers/cart-approval-roles.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
// The process's frozen set, at the platform's build output as the server loads it.
import { mergeFreezeState } from '../../../../packages/platform/dist/tenancy/merge-freeze.js';

/**
 * Issue #3375 — a buyer who moves to another Organization (an approved join
 * request, an operator's assignment, a detach) kept the basket of the old one:
 * it was looked up by account and channel alone, so it could be neither sent for
 * approval in the new Organization nor, without that approval, ordered.
 *
 * The next cart read closes it and opens one of the current Organization, its
 * lines priced afresh, in one transaction (issue #3378).
 */

const RETAIL = { 'x-sales-channel': 'pl_retail', 'accept-language': 'en' };
const strictFull = deepStrict(cartFullResponseSchema);

interface CartRead {
  id: string;
  organizationId: string;
  approvalStatus: string;
  itemCount: number;
  items: Array<{ id: string; productId: string; quantity: number }>;
  previousRejection: { cartId: string } | null;
  previousOrganization: {
    carriedLineCount: number;
    skippedLines: Array<{ productId: string; reason: string }>;
    quoteLeftBehind: boolean;
  } | null;
}

describe('a buyer who changed Organization (issue #3375)', () => {
  let h: BackendServerHandle;
  let from: CartFixtureOrganization;
  let to: CartFixtureOrganization;
  let buyer: { id: string; cookie: string };
  let channelId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const members = { ADMIN: 'administrator', BUYER: 'member' } as const;
    from = await seedCartOrganization(h, { label: 'Issue 3375 from', approvalRequired: true, members });
    to = await seedCartOrganization(h, { label: 'Issue 3375 to', approvalRequired: true, members });
    buyer = from.actors['BUYER']!;
    [{ id: channelId }] = (await sql<{ id: string }>(`select "id" from "sales_channels" where "code" = 'pl_retail'`, [])) as [
      { id: string },
    ];
  }, 60_000);

  afterAll(async () => {
    from?.release();
    to?.release();
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    await move(from.organizationId);
    await sql(`delete from "carts" where "customer_account_id" = ?`, [buyer.id]);
  });

  async function sql<T>(statement: string, params: unknown[]): Promise<T[]> {
    return (await h.em().getConnection().execute(statement, params)) as T[];
  }

  function call(cookie: string, method: 'GET' | 'POST' | 'PATCH', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: { b2b_session: cookie },
      headers: { ...RETAIL, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  }

  /** The move every path makes, and the session that follows it. */
  async function move(organizationId: string, organizationRoleId?: string): Promise<void> {
    const port = h.container.resolve<MembershipPort>('membershipPort');
    await withSystemScope('test: move', () =>
      port.changeOrganization({ customerAccountId: buyer.id, organizationId, source: 'operator', ...(organizationRoleId ? { organizationRoleId } : {}) }),
    );
    CUSTOMER_COOKIES[buyer.cookie] = { customerAccountId: buyer.id, organizationId };
  }

  async function readCart(): Promise<CartRead> {
    const res = await call(buyer.cookie, 'GET', '/api/v1/cart');
    expect(res.statusCode, res.body).toBe(200);
    expect(disagreements(strictFull, res.json())).toEqual([]);
    return (res.json() as { data: CartRead }).data;
  }

  async function add(productId: string, quantity: number): Promise<string> {
    const res = await call(buyer.cookie, 'POST', '/api/v1/cart/items', { productId, quantity });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: CartRead }).data.id;
  }

  const lines = (cart: CartRead) => cart.items.map(({ productId, quantity }) => ({ productId, quantity }));

  async function stored(cartId: string) {
    const [row] = await sql<{
      status: string;
      approval_status: string;
      organization_id: string;
      abandonment_notified_at: Date | null;
    }>(`select "status", "approval_status", "organization_id", "abandonment_notified_at" from "carts" where "id" = ?`, [cartId]);
    return row!;
  }

  async function submit(): Promise<void> {
    const res = await call(buyer.cookie, 'POST', '/api/v1/cart/submit-for-approval');
    expect(res.statusCode, res.body).toBe(200);
  }

  async function pendingIn(org: CartFixtureOrganization): Promise<string[]> {
    const res = await call(org.actors['ADMIN']!.cookie, 'GET', '/api/v1/organization/carts?approvalStatus=pending');
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Array<{ id: string }> }).data.map((cart) => cart.id);
  }

  const inSystem = <T>(fn: (carts: CartService) => Promise<T>) =>
    withSystemScope('test: cart service', () => fn(h.container.resolve<CartService>('cartService')));
  const customer = () => ({ customerAccountId: buyer.id, organizationId: to.organizationId, salesChannelId: channelId });

  it('gets a basket of the new Organization with the lines, and can send it for approval there', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 3);
    await add(SEED_PRODUCT_102_ID, 1);
    await move(to.organizationId);

    const cart = await readCart();
    expect(cart.id).not.toBe(old);
    expect(cart.organizationId).toBe(to.organizationId);
    expect(lines(cart)).toEqual([
      { productId: SEED_PRODUCT_101_ID, quantity: 3 },
      { productId: SEED_PRODUCT_102_ID, quantity: 1 },
    ]);
    expect(cart.previousOrganization).toEqual({ carriedLineCount: 2, skippedLines: [], quoteLeftBehind: false, creationNotAllowed: false });
    // Closed, still the old Organization's, and not one the sweep announces.
    expect(await stored(old)).toEqual({
      status: 'abandoned',
      approval_status: 'not_required',
      organization_id: from.organizationId,
      abandonment_notified_at: null,
    });

    await submit();
    expect(await pendingIn(to)).toContain(cart.id);
  });

  it('answers several first reads at once with one basket that has each line once', async () => {
    for (let round = 0; round < 5; round += 1) {
      await move(from.organizationId);
      await sql(`delete from "carts" where "customer_account_id" = ?`, [buyer.id]);
      await add(SEED_PRODUCT_101_ID, 3);
      await add(SEED_PRODUCT_102_ID, 1);
      await move(to.organizationId);
      const answers = await Promise.all(Array.from({ length: 6 }, () => readCart()));
      expect(new Set(answers.map((cart) => cart.id)).size).toBe(1);
      for (const cart of answers) {
        expect(lines(cart)).toEqual([
          { productId: SEED_PRODUCT_101_ID, quantity: 3 },
          { productId: SEED_PRODUCT_102_ID, quantity: 1 },
        ]);
      }
      const rows = await sql(`select "id" from "carts" where "customer_account_id" = ?`, [buyer.id]);
      expect(rows).toHaveLength(2);
    }
  });

  it('names a line that cannot be bought there, and stops saying so once the buyer changes the basket', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 1);
    const gone = randomUUID();
    await sql(
      `insert into "cart_items" ("id","cart_id","product_id","quantity","unit_price","currency","created_at","updated_at")
       values (?, ?, ?, 2, 10, 'PLN', now() + interval '1 second', now())`,
      [randomUUID(), old, gone],
    );
    await move(to.organizationId);
    expect((await readCart()).previousOrganization).toMatchObject({
      carriedLineCount: 1,
      skippedLines: [{ productId: gone, reason: 'not_purchasable' }],
    });
    await add(SEED_PRODUCT_101_ID, 1);
    expect((await readCart()).previousOrganization).toBeNull();
  });

  it('carries only the products: not the coupon, the payer, the quote mark or an agreed price', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 2);
    await sql(`update "carts" set "applied_promotion_code" = 'OLD', "buying_for_organization_id" = ?, "buying_for_terms" = 'payer' where "id" = ?`, [
      randomUUID(),
      old,
    ]);
    await sql(`update "cart_items" set "unit_price" = 0.01, "agreed_unit_price" = 0.01, "agreed_quantity" = 2, "agreed_currency" = 'PLN' where "cart_id" = ?`, [old]);
    await move(to.organizationId);
    const cart = await readCart();
    const [row] = await sql(
      `select "applied_promotion_code", "buying_for_organization_id", "buying_for_terms", "source_quote_request_id" from "carts" where "id" = ?`,
      [cart.id],
    );
    expect(row).toEqual({
      applied_promotion_code: null,
      buying_for_organization_id: null,
      buying_for_terms: null,
      source_quote_request_id: null,
    });
    const [line] = await sql<{ unit_price: string; agreed_unit_price: string | null }>(
      `select "unit_price", "agreed_unit_price" from "cart_items" where "cart_id" = ?`,
      [cart.id],
    );
    expect(Number(line!.unit_price)).toBeGreaterThan(1);
    expect(line!.agreed_unit_price).toBeNull();
  });

  it('carries nothing from a basket made from a quote, and says so', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 2);
    await sql(`update "carts" set "source_quote_request_id" = ? where "id" = ?`, [randomUUID(), old]);
    await move(to.organizationId);
    const cart = await readCart();
    expect(cart.organizationId).toBe(to.organizationId);
    expect(cart.itemCount).toBe(0);
    expect(cart.previousOrganization).toEqual({ carriedLineCount: 0, skippedLines: [], quoteLeftBehind: true, creationNotAllowed: false });
  });

  it('tells a buyer whose new role may not create a cart why the basket is empty', async () => {
    const role = await seedRoleGranting(h.em(), to.organizationId, []);
    const old = await add(SEED_PRODUCT_101_ID, 2);
    await move(to.organizationId, role);
    const cart = await readCart();
    expect(cart).toMatchObject({ organizationId: to.organizationId, itemCount: 0 });
    expect(cart.previousOrganization).toEqual({
      carriedLineCount: 0,
      skippedLines: [],
      quoteLeftBehind: false,
      creationNotAllowed: true,
    });
    expect(await stored(old)).toMatchObject({ status: 'abandoned' });
  });

  it.each([false, true])('says nothing about a basket that was empty (new role without carts: %s; a quote before)', async (noCarts) => {
    const old = await add(SEED_PRODUCT_101_ID, 1);
    await sql(`delete from "cart_items" where "cart_id" = ?`, [old]);
    if (!noCarts) await sql(`update "carts" set "source_quote_request_id" = ? where "id" = ?`, [randomUUID(), old]);
    await move(to.organizationId, noCarts ? await seedRoleGranting(h.em(), to.organizationId, []) : undefined);
    const cart = await readCart();
    expect(cart.id).not.toBe(old);
    expect(cart.previousOrganization).toBeNull();
  });

  it("takes a basket awaiting approval off the old approver's list with the move itself", async () => {
    const old = await add(SEED_PRODUCT_101_ID, 1);
    await submit();
    expect(await pendingIn(from)).toContain(old);
    await move(to.organizationId);
    await expect.poll(() => pendingIn(from)).not.toContain(old);
    const cart = await readCart();
    expect(cart.approvalStatus).toBe('not_required');
    expect(lines(cart)).toEqual([{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]);
  });

  it('closes an approved basket too: its approval was the old Organization’s', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 1);
    await submit();
    const approve = await call(from.actors['ADMIN']!.cookie, 'POST', `/api/v1/organization/carts/${old}/approve`, {});
    expect(approve.statusCode, approve.body).toBe(200);
    await move(to.organizationId);
    expect((await readCart()).approvalStatus).toBe('not_required');
    expect(await stored(old)).toMatchObject({ status: 'abandoned', approval_status: 'not_required' });
  });

  it('does not touch the old basket: not by a page open, not by a line id', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 1);
    const [line] = (await readCart()).items;
    await sql(`update "carts" set "last_activity_at" = '2020-01-01' where "id" = ?`, [old]);
    await move(to.organizationId);

    const touchedAt = async () =>
      (await sql<{ at: string }>(`select "last_activity_at"::text as "at" from "carts" where "id" = ?`, [old]))[0]!.at;
    expect((await call(buyer.cookie, 'POST', '/api/v1/cart/touch')).statusCode).toBe(204);
    expect(await touchedAt()).toContain('2020-01-01');
    expect((await call(buyer.cookie, 'PATCH', `/api/v1/cart/items/${line!.id}`, { quantity: 9 })).statusCode).toBe(404);

    // Closed by the read, and it stays closed when the buyer comes back.
    await readCart();
    await sql(`delete from "carts" where "customer_account_id" = ? and "status" = 'active'`, [buyer.id]);
    await move(from.organizationId);
    expect((await call(buyer.cookie, 'POST', '/api/v1/cart/touch')).statusCode).toBe(204);
    expect(await stored(old)).toMatchObject({ status: 'abandoned' });
  });

  it('merges a guest basket at sign-in into the basket of the new Organization', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 1);
    await move(to.organizationId);
    const token = `${randomUUID()}${randomUUID()}`.replaceAll('-', '');
    const guest = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      cookies: { b2b_cart_anon: token },
      headers: { ...RETAIL, 'content-type': 'application/json' },
      payload: { productId: SEED_PRODUCT_102_ID, quantity: 2 },
    });
    expect(guest.statusCode, guest.body).toBe(200);

    const outcome = await inSystem((carts) => carts.mergeAnonymousIntoCustomer(token, customer()));
    expect(outcome.destinationCartId).not.toBe(old);
    const cart = await readCart();
    expect(cart.id).toBe(outcome.destinationCartId);
    expect(cart.organizationId).toBe(to.organizationId);
    expect(lines(cart)).toHaveLength(2);
    expect(lines(cart)).toEqual(
      expect.arrayContaining([
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: SEED_PRODUCT_102_ID, quantity: 2 },
      ]),
    );
  });

  it('brings no rejected basket of the old Organization back', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 1);
    await submit();
    const reject = await call(from.actors['ADMIN']!.cookie, 'POST', `/api/v1/organization/carts/${old}/reject`, { reason: 'No' });
    expect(reject.statusCode, reject.body).toBe(200);
    await move(to.organizationId);
    const cart = await readCart();
    expect(cart).toMatchObject({ organizationId: to.organizationId, itemCount: 0, previousRejection: null, previousOrganization: null });
  });

  it('leaves the basket alone while a merge moves the old Organization’s records', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 1);
    await move(to.organizationId);
    mergeFreezeState.freeze('organization', from.organizationId, randomUUID());
    try {
      expect((await readCart()).id).toBe(old);
    } finally {
      mergeFreezeState.clear();
    }
    expect((await readCart()).id).not.toBe(old);
  });

  it('refuses an order for the old basket when the buyer is moved during the checkout', async () => {
    const old = await add(SEED_PRODUCT_101_ID, 1);
    await move(to.organizationId);
    const address = await call(to.actors['ADMIN']!.cookie, 'POST', '/api/v1/organizations/mine/addresses', {
      kind: 'delivery',
      recipientName: 'Issue 3375',
      street: 'ul. Odbioru 8',
      city: 'Warszawa',
      postalCode: '00-337',
      country: 'PL',
      isDefault: true,
    });
    expect(address.statusCode, address.body).toBe(201);
    const addressId = (address.json() as { data: { id: string } }).data.id;
    const res = await call(buyer.cookie, 'POST', '/api/v1/orders', {
      deliveryAddressId: addressId,
      billingAddressId: addressId,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    });
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string; message: string; details: unknown } }).error).toMatchObject({
      code: 'VERSION_CONFLICT',
      message: 'Your organization changed while you were ordering. Review your cart and place the order again.',
      details: { code: 'cart_organization_changed', cartId: old },
    });
    expect(lines(await readCart())).toEqual([{ productId: SEED_PRODUCT_101_ID, quantity: 1 }]);
  });
});
