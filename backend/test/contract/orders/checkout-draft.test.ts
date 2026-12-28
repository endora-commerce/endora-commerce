import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CHECKOUT_DRAFT_MAX_BYTES, CHECKOUT_DRAFT_TTL_SECONDS } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  CUSTOMER_COOKIES,
  OTHER_TEST_CUSTOMER_ID,
  OTHER_TEST_ORGANIZATION_ID,
  TEST_CUSTOMER_ID,
  TEST_ORGANIZATION_ID,
} from '../../helpers/test-actors.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';

/**
 * Issue #3642 — when placement refuses an order, the storefront keeps what the buyer chose at
 * checkout (the note, the delivery and payment methods, the pickup point) with `orders`, in Redis,
 * one draft per buyer session and scoped to the buyer's Organization (Principle XI), so "Try again"
 * reopens checkout as they left it. Nothing of it travels in a URL.
 *
 *  - `GET    /api/v1/checkout/draft` — `{ data: draft | null }`, never cached;
 *  - `PUT    /api/v1/checkout/draft` — replaces it; starts its one-hour TTL;
 *  - `DELETE /api/v1/checkout/draft` — 204.
 */

const BUYER = { b2b_session: 'stub-customer-session' };
const OTHER_ORG_BUYER = { b2b_session: 'stub-customer-session-other-org' };
const URL = '/api/v1/checkout/draft';

const draft = {
  cartId: '00000000-0000-4000-8000-00000000c3c1',
  customerNote: 'Deliver to the back door, please.',
  deliveryMethodId: '00000000-0000-4000-8000-00000000d3d1',
  paymentMethodId: '00000000-0000-4000-8000-00000000e3e1',
  deliveryPoint: {
    methodId: '00000000-0000-4000-8000-00000000d3d1',
    provider: 'parcel_lockers',
    pointId: 'WAW01A',
    label: 'Locker WAW01A',
    address: 'Main St 1, Warsaw',
  },
  // Review of PR #3669 — the addresses as placement resolved them, the invoice data, the payer
  // and a carrier's adapter data are kept too.
  deliveryAddressId: '00000000-0000-4000-8000-00000000a3a1',
  billingAddressId: '00000000-0000-4000-8000-00000000a3a2',
  billingSameAsShipping: false,
  companyInvoice: true,
  billingCompanyName: 'Kept Company sp. z o.o.',
  billingTaxId: 'PL7740001454',
  payerOrganizationId: '00000000-0000-4000-8000-00000000f3f1',
  payerBillingAddressId: '00000000-0000-4000-8000-00000000f3f2',
  shippingAdapterData: { methodId: '00000000-0000-4000-8000-00000000d3d1', values: { targetPoint: 'WAW01A' } },
  labels: { deliveryMethod: 'Parcel locker', paymentMethod: 'Bank transfer', payer: 'Acme Payer' },
};

describe('checkout draft (issue #3642)', () => {
  let h: BackendServerHandle;
  const cookieNames: string[] = [];

  const put = (cookies: Record<string, string> | undefined, payload: unknown) =>
    h.app.inject({ method: 'PUT', url: URL, ...(cookies ? { cookies } : {}), payload: payload as object });
  const get = (cookies?: Record<string, string>) =>
    h.app.inject({ method: 'GET', url: URL, ...(cookies ? { cookies } : {}) });
  const del = (cookies?: Record<string, string>) =>
    h.app.inject({ method: 'DELETE', url: URL, ...(cookies ? { cookies } : {}) });
  const keysOf = (organizationId: string, customerAccountId: string) =>
    h.redis.keys(`b2b:orders:checkout_draft:${organizationId}:${customerAccountId}:*`);

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestCustomer(h.em());
  });

  afterEach(async () => {
    await del(BUYER);
    await del(OTHER_ORG_BUYER);
  });

  afterAll(async () => {
    for (const name of cookieNames) delete CUSTOMER_COOKIES[name];
    await teardownBackendServer(h);
  });

  it('answers null before anything was written, and is never cached', async () => {
    const res = await get(BUYER);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ data: null });
    expect(String(res.headers['cache-control'])).toContain('no-store');
  });

  it('PUT, GET and DELETE round trip', async () => {
    const written = await put(BUYER, draft);
    expect(written.statusCode, written.body).toBe(200);
    expect(written.json()).toEqual({ data: draft });

    const read = await get(BUYER);
    expect(read.statusCode, read.body).toBe(200);
    expect(read.json()).toEqual({ data: draft });
    // A read does not consume it: a reload of checkout reads it again.
    expect((await get(BUYER)).json()).toEqual({ data: draft });

    const dropped = await del(BUYER);
    expect(dropped.statusCode, dropped.body).toBe(204);
    expect((await get(BUYER)).json()).toEqual({ data: null });
    expect(await keysOf(TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID)).toHaveLength(0);
  });

  it('starts a one-hour TTL on PUT, and a GET does not refresh it', async () => {
    await put(BUYER, draft);
    const [key] = await keysOf(TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID);
    expect(key).toBeDefined();
    expect(key).not.toContain('stub-customer-session');
    const ttl = await h.redis.ttl(key!);
    expect(ttl).toBeGreaterThan(CHECKOUT_DRAFT_TTL_SECONDS - 60);
    expect(ttl).toBeLessThanOrEqual(60 * 60);

    await h.redis.expire(key!, 30);
    await get(BUYER);
    expect(await h.redis.ttl(key!)).toBeLessThanOrEqual(30);
  });

  it('refuses a note over 4000 characters', async () => {
    const res = await put(BUYER, { ...draft, customerNote: 'x'.repeat(4001) });
    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect((await get(BUYER)).json()).toEqual({ data: null });
  });

  it('refuses a body over the size cap with 413 before reading it', async () => {
    expect((await put(BUYER, draft)).statusCode).toBe(200);
    const res = await put(BUYER, { ...draft, padding: 'x'.repeat(CHECKOUT_DRAFT_MAX_BYTES) });
    expect(res.statusCode, res.body).toBe(413);
    expect((await get(BUYER)).json()).toEqual({ data: draft });
  });

  it('is not read across tenants: a buyer of another organization sees none', async () => {
    await put(BUYER, draft);
    const other = await get(OTHER_ORG_BUYER);
    expect(other.statusCode, other.body).toBe(200);
    expect(other.json()).toEqual({ data: null });

    // Deleting from the other tenant does not touch this one.
    expect((await del(OTHER_ORG_BUYER)).statusCode).toBe(204);
    expect((await get(BUYER)).json()).toEqual({ data: draft });
    expect(await keysOf(OTHER_TEST_ORGANIZATION_ID, OTHER_TEST_CUSTOMER_ID)).toHaveLength(0);
  });

  it('is bound to the session: the same buyer signed in elsewhere sees none', async () => {
    const elsewhere = 'stub-checkout-draft-second-session';
    CUSTOMER_COOKIES[elsewhere] = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
    cookieNames.push(elsewhere);
    await put(BUYER, draft);
    expect((await get({ b2b_session: elsewhere })).json()).toEqual({ data: null });
  });

  it.each([
    ['GET', () => get()],
    ['PUT', () => put(undefined, draft)],
    ['DELETE', () => del()],
  ])('%s needs a signed-in buyer (401)', async (_method, run) => {
    const res = await run();
    expect(res.statusCode, res.body).toBe(401);
  });

  it('an admin session is not a buyer session', async () => {
    const res = await get({ b2b_session: 'stub-admin-session' });
    expect(res.statusCode, res.body).toBe(401);
  });
});
