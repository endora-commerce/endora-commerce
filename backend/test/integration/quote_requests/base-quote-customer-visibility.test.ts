import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { shareQuoteRequestForTest } from '../../helpers/quote-request-share.js';
import { acceptedQuoteRequest, checkOutBasket, convertQuoteRequestToCart } from '../../helpers/quote-conversion.js';
import { SEED_DELIVERY_METHOD_ID, SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

const ADMIN = { b2b_session: 'stub-admin-session' };

/**
 * `specs/213-quote-base-document/` T014 (SC-003, SC-004, FR-020, FR-023, contracts/customer-api.md
 * §5) — a derived quote that is unshared, or that this customer may not open, leaves no trace on
 * any customer read of its base quote: the raw bodies before and after it exists are equal, and
 * none holds its id, its number or the first 8 characters of its id. Rows are inserted directly,
 * so this proves the readers; the writes are T017's and T032's.
 *
 * **Positive control**: the same search, on the same fixture with the derived quote shared and
 * readable, finds its id and number in the base's detail; the replies that never name a related
 * quote find the base's own number. A search that finds nothing there fails the file.
 */
describe('base quote chain — nothing of an unreadable related quote reaches a customer', () => {
  let h: BackendServerHandle;
  let reader: Record<string, string>;
  let readerId: string;
  let colleagueId: string;
  let base: { id: string; businessId: string };
  const cookies: string[] = [];

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;

  async function account(label: string): Promise<{ id: string; cookies: Record<string, string> }> {
    const em = h.em().fork();
    const created = em.create(CustomerAccount, {
      organizationId: TEST_ORGANIZATION_ID,
      email: `${label}-${randomUUID()}@base-quote-visibility.example`,
      passwordHash: 'x',
      firstName: 'Chain',
      lastName: label,
    });
    await em.persist(created).flush();
    const cookie = `stub-213-${label}-${created.id.slice(0, 8)}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId: created.id, organizationId: TEST_ORGANIZATION_ID };
    cookies.push(cookie);
    return { id: created.id, cookies: { b2b_session: cookie } };
  }

  async function operatorQuote(customerAccountId: string): Promise<{ id: string; businessId: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/quote-requests',
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 10 }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    const { id, businessId } = (res.json() as { data: { id: string; businessId: string } }).data;
    return { id, businessId };
  }

  /** A derived quote of `base`, inserted directly: unshared unless `shared`, of `contact`. */
  async function derivedQuote(contact: string, shared: boolean): Promise<{ id: string; businessId: string }> {
    const id = randomUUID();
    const businessId = `QR-213-${id.slice(0, 8)}`;
    await sql(
      `insert into "quote_requests" ("id","business_id","organization_id","customer_account_id","status","currency",
         "shared_with_customer","shared_at","base_quote_request_id","base_quote_on_share","created_at","updated_at")
       select ?, ?, "organization_id", ?, ?, "currency", ?, ?, "id", 'close', now(), now() from "quote_requests" where "id" = ?`,
      [id, businessId, contact, shared ? 'Pending' : 'Created from admin', shared, shared ? new Date() : null, base.id],
    );
    return { id, businessId };
  }

  /** Every customer reply about the base quote, as raw bodies with per-request values removed. */
  async function replies(as: Record<string, string>): Promise<Record<string, string>> {
    const get = async (url: string) => (await h.app.inject({ method: 'GET', url, cookies: as })).body;
    const refused = async (reply: Promise<{ statusCode: number; body: string }>) => {
      const res = await reply;
      expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
      return res.body;
    };
    const post = async (url: string, payload: Record<string, unknown>) =>
      refused(h.app.inject({ method: 'POST', url, cookies: as, payload }));
    const bodies: Record<string, string> = {
      list: await get('/api/v1/quote-requests'),
      detail: await get(`/api/v1/quote-requests/${base.id}`),
      notifications: await get('/api/v1/storefront/notifications'),
      unreadCount: await get('/api/v1/storefront/notifications/unread-count'),
      // The refused actions on the base: it is not Approved, and no revision awaits the customer.
      convert: await post(`/api/v1/quote-requests/${base.id}/convert-to-order`, {}),
      accept: await post(`/api/v1/quote-requests/${base.id}/accept-revision`, { expectedRevisionNumber: 99 }),
      reject: await post(`/api/v1/quote-requests/${base.id}/reject-revision`, { expectedRevisionNumber: 99 }),
      // The draft edit: an operator's quote is not the customer's draft, and the version is stale besides.
      edit: await refused(
        h.app.inject({
          method: 'PATCH',
          url: `/api/v1/quote-requests/${base.id}`,
          cookies: as,
          headers: { 'if-match': '"999"' },
          payload: { headerNote: 'never stored' },
        }),
      ),
    };
    return Object.fromEntries(
      Object.entries(bodies).map(([key, body]) => [key, body.replace(/"(requestId|traceId)":"[^"]*"/g, '"$1":"-"')]),
    );
  }

  function expectNoTrace(bodies: Record<string, string>, quote: { id: string; businessId: string }): void {
    for (const [reply, body] of Object.entries(bodies)) {
      for (const needle of [quote.id, quote.businessId, quote.id.slice(0, 8)]) {
        expect(body.includes(needle), `${reply} holds ${needle}`).toBe(false);
      }
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const member = await account('reader');
    reader = member.cookies;
    readerId = member.id;
    colleagueId = (await account('colleague')).id;
    base = await operatorQuote(readerId);
    await shareQuoteRequestForTest(h.app, base.id);
    // The first read of the detail records the revision as seen; the comparisons start after it.
    await replies(reader);
  }, 120_000);

  afterAll(async () => {
    await sql(`update "quote_requests" set "base_quote_request_id" = null where "base_quote_request_id" = ?`, [base.id]);
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await teardownBackendServer(h);
  });

  it('an unshared derived quote: every reply about the base is unchanged and names nothing of it', async () => {
    const before = await replies(reader);
    const unshared = await derivedQuote(readerId, false);
    const after = await replies(reader);
    expect(after).toEqual(before);
    expectNoTrace(after, unshared);
  });

  it('a shared derived quote this customer may not open: unchanged, and named nowhere', async () => {
    const before = await replies(reader);
    const theirs = await derivedQuote(colleagueId, true);
    const after = await replies(reader);
    expect(after).toEqual(before);
    expectNoTrace(after, theirs);
  });

  it('positive control: shared and readable, the base’s detail names it; the other replies name the base', async () => {
    const mine = await derivedQuote(readerId, true);
    const bodies = await replies(reader);
    expect(bodies['detail']).toContain(mine.id);
    expect(bodies['detail']).toContain(mine.businessId);
    expect(bodies['list']).toContain(base.businessId);
    const derived = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${mine.id}`, cookies: reader });
    expect(derived.body).toContain(base.businessId);
  });
});

/**
 * T014, continued — the basket and the order of a base quote (contracts/customer-api.md §5: "cart and
 * checkout preview holding A, order detail of an order from A"). The buyer's basket holds one
 * accepted base quote, and an order was placed from another; derived quotes of both, unshared or of a
 * colleague, change none of the three replies and appear in none.
 *
 * **Positive control.** The order detail names its base quote by id, so the search finds it there.
 * The basket and the preview name no quote at all; their control is the base's agreed price and total,
 * which prove the reply is the one holding the base.
 */
describe('base quote chain — the basket and the order of a base quote name nothing of a derived quote', () => {
  let h: BackendServerHandle;
  const BUYER = { b2b_session: 'stub-customer-session' };
  /** The accepted base the basket holds, and the one an order was placed from. */
  let inBasket: { id: string; businessId: string };
  let ordered: { id: string; businessId: string };
  let orderId: string;
  let colleagueId: string;
  const derived: string[] = [];

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;

  /** A number no other text of a reply contains by chance (a fresh database numbers from 1). */
  async function renumber(id: string): Promise<{ id: string; businessId: string }> {
    const businessId = `Q213-${randomUUID().slice(0, 8)}`;
    await sql(`update "quote_requests" set "business_id" = ? where "id" = ?`, [businessId, id]);
    return { id, businessId };
  }

  async function derivedOf(base: string, contact: string, shared: boolean): Promise<{ id: string; businessId: string }> {
    const id = randomUUID();
    const businessId = `QR-213-${id.slice(0, 8)}`;
    await sql(
      `insert into "quote_requests" ("id","business_id","organization_id","customer_account_id","status","currency",
         "shared_with_customer","shared_at","base_quote_request_id","base_quote_on_share","created_at","updated_at")
       select ?, ?, "organization_id", ?, ?, "currency", ?, ?, "id", 'close', now(), now() from "quote_requests" where "id" = ?`,
      [id, businessId, contact, shared ? 'Pending' : 'Created from admin', shared, shared ? new Date() : null, base],
    );
    derived.push(id);
    return { id, businessId };
  }

  async function replies(): Promise<Record<string, string>> {
    const bodies: Record<string, string> = {
      basket: (await h.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: BUYER })).body,
      preview: (
        await h.app.inject({
          method: 'POST',
          url: '/api/v1/orders/preview-total',
          cookies: BUYER,
          payload: { deliveryMethodId: SEED_DELIVERY_METHOD_ID, paymentMethodId: SEED_PAYMENT_METHOD_ID },
        })
      ).body,
      order: (await h.app.inject({ method: 'GET', url: `/api/v1/orders/${orderId}`, cookies: BUYER })).body,
    };
    return Object.fromEntries(
      Object.entries(bodies).map(([key, body]) => [key, body.replace(/"(requestId|traceId)":"[^"]*"/g, '"$1":"-"')]),
    );
  }

  function expectNoTrace(bodies: Record<string, string>, quote: { id: string; businessId: string }): void {
    for (const [reply, body] of Object.entries(bodies)) {
      for (const needle of [quote.id, quote.businessId, quote.id.slice(0, 8)]) {
        expect(body.includes(needle), `${reply} holds ${needle}`).toBe(false);
      }
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em().fork();
    const colleague = em.create(CustomerAccount, {
      organizationId: TEST_ORGANIZATION_ID,
      email: `colleague-${randomUUID()}@base-quote-visibility.example`,
      passwordHash: 'x',
      firstName: 'Chain',
      lastName: 'colleague',
    });
    await em.persist(colleague).flush();
    colleagueId = colleague.id;
    ordered = await renumber((await acceptedQuoteRequest(h, { agreedUnitPrice: 13.37, quantity: 3 })).id);
    await convertQuoteRequestToCart(h, ordered.id);
    orderId = (await checkOutBasket(h)).id;
    inBasket = await renumber((await acceptedQuoteRequest(h, { agreedUnitPrice: 11.25, quantity: 7 })).id);
    await convertQuoteRequestToCart(h, inBasket.id);
  }, 180_000);

  afterAll(async () => {
    if (derived.length > 0) {
      await sql(`update "quote_requests" set "base_quote_request_id" = null where "id" in (${derived.map(() => '?').join(',')})`, derived);
    }
    await teardownBackendServer(h);
  });

  it('an unshared derived quote of each base: the three replies are unchanged and name nothing of it', async () => {
    const before = await replies();
    const ofBasket = await derivedOf(inBasket.id, TEST_CUSTOMER_ID, false);
    const ofOrder = await derivedOf(ordered.id, TEST_CUSTOMER_ID, false);
    const after = await replies();
    expect(after).toEqual(before);
    expectNoTrace(after, ofBasket);
    expectNoTrace(after, ofOrder);
  });

  it('a shared derived quote of a colleague: unchanged, and named nowhere', async () => {
    const before = await replies();
    const ofBasket = await derivedOf(inBasket.id, colleagueId, true);
    const ofOrder = await derivedOf(ordered.id, colleagueId, true);
    const after = await replies();
    expect(after).toEqual(before);
    expectNoTrace(after, ofBasket);
    expectNoTrace(after, ofOrder);
  });

  it('positive control: the order names its base by id; the basket and the preview hold the base’s price', async () => {
    const bodies = await replies();
    expect(bodies['order']).toContain(ordered.id);
    expect(bodies['basket']).toContain('"unitPrice":{"amount":11.25');
    expect(bodies['preview']).toContain('"total":78.75');
    // A readable shared derived quote is still named by none of them: they name no related quote at all.
    const mine = await derivedOf(inBasket.id, TEST_CUSTOMER_ID, true);
    const readable = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${inBasket.id}`, cookies: BUYER });
    expect(readable.body).toContain(mine.businessId);
    expectNoTrace(await replies(), mine);
  });
});
