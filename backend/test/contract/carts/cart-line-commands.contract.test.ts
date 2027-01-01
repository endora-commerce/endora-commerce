import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { seedCartOrganization, type CartFixtureOrganization } from '../../helpers/cart-approval-roles.js';
import { Cart, CartAuditEntry, CartItem } from '../../helpers/package-entities.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_101_SKU } from '../../helpers/seed-catalog.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID, TEST_CUSTOMER_RFQ_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — a cart's line writes run as Commands. Over HTTP each line
 * added, quantity changed and line removed leaves exactly one audit-log entry
 * about the cart (`cart.line_added`, `cart.line_qty_changed`,
 * `cart.line_removed`) and its row on the cart's history, as before; the
 * approval re-arm a line write causes keeps its own entry
 * (`cart.approval_resubmission_required`, with the state codes).
 *
 * The entry names the actor the request had (`specs/conventions/audit-state.md`
 * §7):
 *
 *  - a buyer acting for themselves is `actorCustomerAccountId`, with no IP
 *    address or user agent — unchanged;
 *  - an operator acting as a buyer is `actorAdminUserId` with the buyer on
 *    `impersonatedCustomerAccountId`, as before, and the entry now carries the
 *    request's IP address and user agent;
 *  - an administrator creating an order for a customer — whose lines are
 *    written into a working basket — is `actorAdminUserId`, with the request's
 *    IP address and user agent. The hand-written entry named the customer;
 *  - an API key placing an order through the intake
 *    (`POST /api/v1/external/orders`) — whose lines are written into a working
 *    basket too — is no actor, with the request's IP address and user agent.
 *    The hand-written entry named the key's bound customer;
 *  - the guest basket merged in at sign-in runs in a request that identifies
 *    nobody yet: its entry names no actor, as before, and the approval re-arm
 *    it causes now names none either (the hand-written entry named the
 *    customer signing in). Neither records network details.
 *
 * Every Organization and cart here is this file's own, except the order
 * created for the harness customer, whose entries are found by its basket.
 */
const CHANNEL = { 'x-sales-channel': 'pl_retail' };
const USER_AGENT = 'cart-line-commands-test';
const ADMIN = { b2b_session: 'stub-admin-session' };

interface EntryColumns {
  action: string;
  actorAdminUserId: string | null;
  actorCustomerAccountId: string | null;
  impersonatedCustomerAccountId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  stateBefore: unknown;
  stateAfter: unknown;
}

describe('cart line writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  let org: CartFixtureOrganization;

  beforeAll(async () => {
    h = await setupBackendServer();
    org = await seedCartOrganization(h, {
      label: 'Issue 2474 line writes',
      approvalRequired: true,
      members: { BUYER: 'member', IMPERSONATED: 'member', APPROVER: 'administrator' },
    });
  }, 60_000);

  afterAll(async () => {
    org?.release();
    await teardownBackendServer(h);
  });

  function call(
    cookies: Record<string, string>,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ) {
    return h.app.inject({
      method,
      url,
      cookies,
      headers: { ...CHANNEL, 'user-agent': USER_AGENT, ...(payload ? { 'content-type': 'application/json' } : {}) },
      ...(payload ? { payload } : {}),
    });
  }

  const as = (key: string) => ({ b2b_session: org.actors[key]!.cookie });

  async function entriesOf(cartId: string): Promise<EntryColumns[]> {
    const rows = await withSystemScope('#2474 test: read its cart entries', () =>
      h.em().fork().find(AuditLogEntry, { objectType: 'cart', objectId: cartId }, { orderBy: { actedAt: 'asc', id: 'asc' } }),
    );
    return rows.map((row) => ({
      action: row.action,
      actorAdminUserId: row.actorAdminUserId ?? null,
      actorCustomerAccountId: row.actorCustomerAccountId ?? null,
      impersonatedCustomerAccountId: row.impersonatedCustomerAccountId ?? null,
      ipAddress: row.ipAddress ?? null,
      userAgent: row.userAgent ?? null,
      stateBefore: row.stateBefore ?? null,
      stateAfter: row.stateAfter ?? null,
    }));
  }

  async function historyOf(cartId: string): Promise<string[]> {
    const rows = await withSystemScope('#2474 test: read its cart history', () =>
      h.em().fork().find(CartAuditEntry, { cartId }, { orderBy: { occurredAt: 'asc' } }),
    );
    return rows.map((row) => row.action);
  }

  const customerEntry = (customerAccountId: string) => ({
    actorAdminUserId: null,
    actorCustomerAccountId: customerAccountId,
    impersonatedCustomerAccountId: null,
    ipAddress: null,
    userAgent: null,
  });

  it('a buyer adds, changes and removes a line: one entry each, naming the buyer, with no network details', async () => {
    const buyer = org.actors['BUYER']!;
    const add = await call(as('BUYER'), 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(add.statusCode, add.body).toBe(200);
    const { id: cartId, items } = (add.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    const itemId = items[0]!.id;

    const change = await call(as('BUYER'), 'PATCH', `/api/v1/cart/items/${itemId}`, { quantity: 3 });
    expect(change.statusCode, change.body).toBe(200);
    const remove = await call(as('BUYER'), 'DELETE', `/api/v1/cart/items/${itemId}`);
    expect(remove.statusCode, remove.body).toBe(200);

    const lineWrites = (await entriesOf(cartId)).filter((entry) => entry.action.startsWith('cart.line_'));
    expect(lineWrites).toEqual(
      ['cart.line_added', 'cart.line_qty_changed', 'cart.line_removed'].map((action) => ({
        action,
        ...customerEntry(buyer.id),
        stateBefore: null,
        stateAfter: null,
      })),
    );
    expect((await historyOf(cartId)).filter((action) => action.startsWith('line_'))).toEqual([
      'line_added',
      'line_qty_changed',
      'line_removed',
    ]);
  });

  it('a line added to an approved basket re-arms it on an entry of its own, before the line’s', async () => {
    const buyer = org.actors['BUYER']!;
    const add = await call(as('BUYER'), 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(add.statusCode, add.body).toBe(200);
    const cartId = (add.json() as { data: { id: string } }).data.id;
    expect((await call(as('BUYER'), 'POST', '/api/v1/cart/submit-for-approval')).statusCode).toBe(200);
    const approve = await call(as('APPROVER'), 'POST', `/api/v1/organization/carts/${cartId}/approve`);
    expect(approve.statusCode, approve.body).toBe(200);

    const again = await call(as('BUYER'), 'POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(again.statusCode, again.body).toBe(200);
    expect((again.json() as { data: { approvalStatus: string } }).data.approvalStatus).toBe('not_required');

    const entries = await entriesOf(cartId);
    expect(entries.slice(-2)).toEqual([
      {
        action: 'cart.approval_resubmission_required',
        ...customerEntry(buyer.id),
        stateBefore: { state: 'approved' },
        stateAfter: { state: 'not_required' },
      },
      { action: 'cart.line_added', ...customerEntry(buyer.id), stateBefore: null, stateAfter: null },
    ]);
    expect((await historyOf(cartId)).slice(-2)).toEqual(['approval_resubmission_required', 'line_added']);
  });

  it('an operator acting as a buyer adds a line: the operator and the buyer, with the request’s IP address and user agent', async () => {
    const impersonated = org.actors['IMPERSONATED']!;
    const session = await h.sessionService.createSession({
      kind: 'impersonation',
      customerAccountId: impersonated.id,
      impersonatorAdminUserId: TEST_ADMIN_ID,
    });
    const add = await call({ b2b_session: session.cookieValue }, 'POST', '/api/v1/cart/items', {
      productId: SEED_PRODUCT_101_ID,
      quantity: 1,
    });
    expect(add.statusCode, add.body).toBe(200);
    const cartId = (add.json() as { data: { id: string } }).data.id;

    const [entry, ...rest] = (await entriesOf(cartId)).filter((e) => e.action === 'cart.line_added');
    expect(rest).toEqual([]);
    expect(entry).toMatchObject({
      actorAdminUserId: TEST_ADMIN_ID,
      actorCustomerAccountId: null,
      impersonatedCustomerAccountId: impersonated.id,
      userAgent: USER_AGENT,
    });
    expect(entry?.ipAddress ?? null).not.toBeNull();
  });

  it('a guest basket merged into an approved basket at sign-in: the re-arm and the merge, with no actor and no network details', async () => {
    const em = h.em().fork();
    const channelId = await systemDefaultSalesChannelId(em);
    const priors = await em.find(Cart, { customerAccountId: TEST_CUSTOMER_RFQ_ID, status: 'active' });
    for (const prior of priors) await em.nativeDelete(CartItem, { cartId: prior.id });
    await em.nativeDelete(Cart, { customerAccountId: TEST_CUSTOMER_RFQ_ID, status: 'active' });
    const basket = em.create(Cart, {
      customerAccountId: TEST_CUSTOMER_RFQ_ID,
      organizationId: TEST_ORGANIZATION_ID,
      status: 'active',
      approvalStatus: 'approved',
      salesChannelId: channelId,
    });
    await em.persist(basket).flush();

    const anonToken = `anon-2474-merge-${Date.now()}`;
    const add = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 1 },
      cookies: { b2b_cart_anon: anonToken },
    });
    expect(add.statusCode, add.body).toBe(200);
    const login = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/login',
      payload: { email: 'stub-customer-rfq@example.com', password: STUB_CUSTOMER_PASSWORD },
      cookies: { b2b_cart_anon: anonToken },
      headers: { 'user-agent': USER_AGENT },
    });
    expect(login.statusCode, login.body).toBe(200);
    expect((login.json() as { data: { basketMerge?: { outcome: string } } }).data.basketMerge?.outcome).toBe('merged');

    const none = { actorAdminUserId: null, actorCustomerAccountId: null, impersonatedCustomerAccountId: null, ipAddress: null, userAgent: null };
    expect(await entriesOf(basket.id)).toEqual([
      { action: 'cart.approval_resubmission_required', ...none, stateBefore: { state: 'approved' }, stateAfter: { state: 'not_required' } },
      { action: 'cart.cart_merged_from_anon', ...none, stateBefore: null, stateAfter: null },
    ]);
    expect(await historyOf(basket.id)).toEqual(['approval_resubmission_required', 'cart_merged_from_anon']);
    await em.nativeDelete(CartItem, { cartId: basket.id });
    await em.nativeDelete(Cart, { id: basket.id });
  });

  it('an administrator creates an order: its basket’s lines name the administrator, with the request’s IP address and user agent', async () => {
    const since = new Date(Date.now() - 1000);
    const res = await call(ADMIN, 'POST', '/api/v1/admin/orders', {
      customerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: await systemDefaultSalesChannelId(h.em()),
      items: [
        { productId: SEED_PRODUCT_101_ID, quantity: 1 },
        { productId: SEED_PRODUCT_101_ID, quantity: 2 },
      ],
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
      deliveryAddress: {
        recipientName: 'Issue 2474 Recipient',
        street: 'Line St 1',
        city: 'Warsaw',
        postalCode: '00-001',
        country: 'PL',
        saveToAddressBook: false,
      },
      billingAddress: {
        recipientName: 'Issue 2474 Recipient',
        street: 'Line St 1',
        city: 'Warsaw',
        postalCode: '00-001',
        country: 'PL',
        saveToAddressBook: false,
      },
    });
    expect(res.statusCode, res.body).toBe(201);

    const baskets = await withSystemScope('#2474 test: find the order’s basket', () =>
      h.em().fork().find(CartAuditEntry, { action: 'line_added', actorId: TEST_CUSTOMER_ID, occurredAt: { $gte: since } }),
    );
    const cartIds = [...new Set(baskets.map((row) => row.cartId))];
    expect(cartIds).toHaveLength(1);
    const entries = (await entriesOf(cartIds[0]!)).filter((e) => e.action === 'cart.line_added');
    // One entry per line, as the hand-written writer landed one row per line.
    expect(entries).toHaveLength(2);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        actorAdminUserId: TEST_ADMIN_ID,
        actorCustomerAccountId: null,
        impersonatedCustomerAccountId: null,
        userAgent: USER_AGENT,
      });
      expect(entry.ipAddress).not.toBeNull();
    }
  });

  it('an API key places an order: its basket’s lines name no actor, with the request’s IP address and user agent', async () => {
    const channelId = await systemDefaultSalesChannelId(h.em());
    const minted = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      cookies: ADMIN,
      payload: {
        name: `Issue 2474 line writes ${randomUUID().slice(0, 8)}`,
        scopes: ['orders:read', 'orders:write'],
        binding: { organizationId: TEST_ORGANIZATION_ID, salesChannelId: channelId, customerAccountId: TEST_CUSTOMER_ID },
      },
    });
    expect(minted.statusCode, minted.body).toBe(201);
    const token = (minted.json() as { data: { bearerToken: string } }).data.bearerToken;

    // The customer's baskets that already hold a line: the order created above is the same customer's.
    const basketsOf = () =>
      withSystemScope('#2474 test: find the intake’s basket', () =>
        h.em().fork().find(CartAuditEntry, { action: 'line_added', actorId: TEST_CUSTOMER_ID }),
      );
    const before = new Set((await basketsOf()).map((row) => row.cartId));
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/external/orders',
      headers: { authorization: `Bearer ${token}`, 'idempotency-key': `2474-${randomUUID()}`, 'user-agent': USER_AGENT },
      payload: {
        lines: [
          { sku: SEED_PRODUCT_101_SKU, quantity: 1 },
          { sku: SEED_PRODUCT_101_SKU, quantity: 2 },
        ],
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
      },
    });
    expect(res.statusCode, res.body).toBe(201);

    const baskets = (await basketsOf()).filter((row) => !before.has(row.cartId));
    const cartIds = [...new Set(baskets.map((row) => row.cartId))];
    expect(cartIds).toHaveLength(1);
    const entries = (await entriesOf(cartIds[0]!)).filter((e) => e.action === 'cart.line_added');
    // One entry per line written: the intake's batch keeps or merges the two lines as it always has.
    expect(entries).toHaveLength(baskets.length);
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      expect(entry).toMatchObject({
        actorAdminUserId: null,
        actorCustomerAccountId: null,
        impersonatedCustomerAccountId: null,
        userAgent: USER_AGENT,
      });
      expect(entry.ipAddress).not.toBeNull();
    }
  });
});
