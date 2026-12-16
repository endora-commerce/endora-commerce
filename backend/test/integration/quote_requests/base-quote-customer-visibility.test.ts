import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { shareQuoteRequestForTest } from '../../helpers/quote-request-share.js';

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
    const post = async (url: string, payload: Record<string, unknown>) =>
      (await h.app.inject({ method: 'POST', url, cookies: as, payload })).body;
    const bodies: Record<string, string> = {
      list: await get('/api/v1/quote-requests'),
      detail: await get(`/api/v1/quote-requests/${base.id}`),
      notifications: await get('/api/v1/storefront/notifications'),
      unreadCount: await get('/api/v1/storefront/notifications/unread-count'),
      // The refused actions on the base: it is not Approved, and no revision awaits the customer.
      convert: await post(`/api/v1/quote-requests/${base.id}/convert-to-order`, {}),
      accept: await post(`/api/v1/quote-requests/${base.id}/accept-revision`, { expectedRevisionNumber: 99 }),
      reject: await post(`/api/v1/quote-requests/${base.id}/reject-revision`, { expectedRevisionNumber: 99 }),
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
