import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import {
  ADMIN_COOKIES,
  OTHER_TEST_ORGANIZATION_ID,
  TEST_ADMIN_ID,
  TEST_CUSTOMER_ID,
  TEST_ORGANIZATION_ID,
} from '../../helpers/test-actors.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { quoteFootprint } from '../../helpers/base-quote-footprint.js';
import { shareQuoteRequestForTest } from '../../helpers/quote-request-share.js';
import { AdminRole, AdminUser, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { QUOTE_REQUESTS_SETTING_CODES } from '../../../../packages/modules/quote_requests/src/manifest.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const OTHER_CUSTOMER = { b2b_session: 'stub-customer-session-other-org' };
const QR = '/api/v1/admin/quote-requests';
const CQ = '/api/v1/quote-requests';

type Cookies = Record<string, string>;
interface Verb {
  readonly name: string;
  readonly audience: 'admin' | 'customer';
  readonly send: (id: string, cookies: Cookies) => Promise<{ statusCode: number; body: string }>;
  /** Whether the verb writes to the customer's basket, so its lines are compared too. */
  readonly basket?: boolean;
}

/**
 * `specs/213-quote-base-document/` T021 (FR-014, FR-023, FR-054, FR-057, SC-008) — a *Superseded* quote
 * refuses every verb of FR-054 with `409 RFQ_SUPERSEDED` and changes nothing; for each verb a caller
 * who may not see the quote gets the `404` of an unknown id, byte for byte, so the refusal never tells
 * that the quote exists. Reading, the PDF download, assignment, a derivation and *Submit again* work,
 * and the expiry sweep leaves it.
 *
 * Phase 5 comes before the share that supersedes (phase 7), so the status is written directly; the
 * quote is otherwise an ordinary shared operator quote, `Approved` before it was closed, which is the
 * state in which every one of these verbs had something to refuse or to do.
 */
describe('a Superseded quote refuses every change and every order, and says why', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const REP_SESSION = `stub-213-superseded-rep-${stamp}`;
  const REP = { b2b_session: REP_SESSION };
  let quote: { id: string; version: number; revision: number };

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  const inject = (method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, cookies: Cookies, payload?: unknown, ifMatch?: number) =>
    h.app.inject({ method, url, cookies, ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }), ...(ifMatch === undefined ? {} : { headers: { 'if-match': `"${ifMatch}"` } }) });
  /** Bodies compared byte for byte, the values that differ per request removed. */
  const normalised = (body: string, id: string) =>
    body.replace(/"(requestId|traceId)":"[^"]*"/g, '"$1":"-"').split(id).join('<id>');
  const basketLines = () =>
    sql(
      `select ci."id", ci."product_id", ci."quantity", ci."unit_price" from "cart_items" ci join "carts" c on c."id" = ci."cart_id"
        where c."customer_account_id" = ? order by ci."id"`,
      [TEST_CUSTOMER_ID],
    );

  const verbs: Verb[] = [
    { name: 'accept', audience: 'customer', send: (id, c) => inject('POST', `${CQ}/${id}/accept-revision`, c, { expectedRevisionNumber: quote.revision }) },
    { name: 'reject', audience: 'customer', send: (id, c) => inject('POST', `${CQ}/${id}/reject-revision`, c, { expectedRevisionNumber: quote.revision }) },
    { name: 'customer edit', audience: 'customer', send: (id, c) => inject('PATCH', `${CQ}/${id}`, c, { headerNote: 'never stored' }, quote.version) },
    { name: 'customer basket', audience: 'customer', basket: true, send: (id, c) => inject('POST', `${CQ}/${id}/convert-to-order`, c, {}) },
    {
      name: 'modify',
      audience: 'admin',
      send: (id, c) => inject('PATCH', `${QR}/${id}`, c, { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 9, agreedUnitPrice: 1 }] }, quote.version),
    },
    { name: 'share', audience: 'admin', send: (id, c) => inject('POST', `${QR}/${id}/share`, c, {}) },
    { name: 'approve', audience: 'admin', send: (id, c) => inject('POST', `${QR}/${id}/approve`, c, {}) },
    { name: 'cancel', audience: 'admin', send: (id, c) => inject('POST', `${QR}/${id}/cancel`, c, {}) },
    { name: 'change parties', audience: 'admin', send: (id, c) => inject('PATCH', `${QR}/${id}/parties`, c, { payerOrganizationId: TEST_ORGANIZATION_ID }, quote.version) },
    { name: 'send PDF', audience: 'admin', send: (id, c) => inject('POST', `${QR}/${id}/pdf/send`, c, { recipients: ['buyer@example.com'] }) },
    { name: 'representative basket', audience: 'admin', basket: true, send: (id, c) => inject('POST', `${QR}/${id}/prepare-customer-basket`, c, {}) },
  ];

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestCustomer(h.em().fork());
    // A representative who reaches another Organization only; the quote's Organization is a
    // colleague's (one nobody is assigned to is in every reach).
    const em = h.orm.em.fork();
    let role = await em.findOne(AdminRole, { code: 'sales_representative' });
    const grants = ['rfqs:handle', 'customers:read'];
    if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: grants });
    else role.permissions = Array.from(new Set([...role.permissions, ...grants]));
    await em.persist(role).flush();
    const rep = (label: string) =>
      em.create(AdminUser, {
        email: `213-sup-${label}-${stamp}@scope.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '213',
        lastName: label,
      });
    const outOfReach = rep('out');
    const colleague = rep('colleague');
    await em.persist([outOfReach, colleague]).flush();
    await em
      .persist([
        em.create(OrganizationSalesRepAssignment, { organizationId: OTHER_TEST_ORGANIZATION_ID, adminUserId: outOfReach.id }),
        em.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: colleague.id }),
      ])
      .flush();
    ADMIN_COOKIES[REP_SESSION] = { adminUserId: outOfReach.id };

    const created = await inject('POST', QR, ADMIN, {
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 3, agreedUnitPrice: 12.5 }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const { id } = (created.json() as { data: { id: string } }).data;
    await shareQuoteRequestForTest(h.app, id);
    // Accepted, then closed by a newer quote: what the closure of phase 7 leaves.
    await sql(
      `update "quote_requests" set "status" = 'Superseded', "superseded_at" = now(), "approved_at" = now(),
              "awaiting_customer_revision_acceptance" = false, "version" = "version" + 1 where "id" = ?`,
      [id],
    );
    const [row] = await sql<Array<{ version: number; current_revision_number: number }>>(
      `select "version", "current_revision_number" from "quote_requests" where "id" = ?`,
      [id],
    );
    quote = { id, version: row!.version, revision: row!.current_revision_number };
    // The customer reads it once, so the footprint's detail has recorded its revision as seen.
    expect((await inject('GET', `${CQ}/${id}`, CUSTOMER)).statusCode).toBe(200);
  }, 120_000);
  afterAll(async () => {
    delete ADMIN_COOKIES[REP_SESSION];
    await teardownBackendServer(h);
  });

  it.each(verbs.map((verb) => [verb.name, verb] as const))('%s: 409 RFQ_SUPERSEDED, nothing changed', async (_name, verb) => {
    const before = await quoteFootprint(h, quote.id, CUSTOMER);
    const basketBefore = await basketLines();
    const res = await verb.send(quote.id, verb.audience === 'admin' ? ADMIN : CUSTOMER);
    expect(res.statusCode, res.body).toBe(409);
    expect((JSON.parse(res.body) as { error: { code: string; message: string } }).error).toMatchObject({ code: 'RFQ_SUPERSEDED' });
    // It names no quote.
    expect(res.body).not.toContain(quote.id);
    expect(await quoteFootprint(h, quote.id, CUSTOMER)).toEqual(before);
    if (verb.basket) expect(await basketLines()).toEqual(basketBefore);
  });

  it.each(verbs.map((verb) => [verb.name, verb] as const))(
    '%s: a caller who may not see the quote gets the 404 of an unknown id, byte for byte',
    async (_name, verb) => {
      const stranger = verb.audience === 'admin' ? REP : OTHER_CUSTOMER;
      const unknownId = randomUUID();
      const hidden = await verb.send(quote.id, stranger);
      const unknown = await verb.send(unknownId, stranger);
      expect(hidden.statusCode, hidden.body).toBe(404);
      expect(normalised(hidden.body, quote.id)).toBe(normalised(unknown.body, unknownId));
    },
  );

  it('reading, the PDF download, assignment, a derivation and Submit again work', async () => {
    const adminDetail = await inject('GET', `${QR}/${quote.id}`, ADMIN);
    expect(adminDetail.statusCode, adminDetail.body).toBe(200);
    expect((adminDetail.json() as { data: { status: string; supersededAt: string | null } }).data).toMatchObject({ status: 'Superseded' });
    const customerDetail = await inject('GET', `${CQ}/${quote.id}`, CUSTOMER);
    expect(customerDetail.statusCode, customerDetail.body).toBe(200);
    expect((customerDetail.json() as { data: { status: string } }).data.status).toBe('Superseded');
    const pdf = await inject('GET', `${QR}/${quote.id}/pdf`, ADMIN);
    expect(pdf.statusCode, pdf.body.slice(0, 200)).toBe(200);
    const draft = await inject('GET', `${QR}/${quote.id}/derivation-draft`, ADMIN);
    expect(draft.statusCode, draft.body).toBe(200);
    expect((draft.json() as { data: { baseQuoteOnShareDefault: string | null } }).data.baseQuoteOnShareDefault).toBeNull();
    const assign = await inject('POST', `${QR}/${quote.id}/assign`, ADMIN, { adminUserId: TEST_ADMIN_ID });
    expect(assign.statusCode, assign.body).toBe(200);
    const again = await inject('POST', `${CQ}/${quote.id}/resubmit`, CUSTOMER, {});
    expect(again.statusCode, again.body).toBe(201);
    const [after] = await sql<Array<{ status: string }>>(`select "status" from "quote_requests" where "id" = ?`, [quote.id]);
    expect(after!.status).toBe('Superseded');
  });

  it('the expiry sweep leaves it, though it is overdue; an overdue open quote beside it expires', async () => {
    await h.settings.adminService.setValueForAllChannels(QUOTE_REQUESTS_SETTING_CODES.EXPIRY_DAYS, 14, null, { actorAdminUserId: null });
    await new Promise((resolve) => setTimeout(resolve, 60));
    const control = await inject('POST', QR, ADMIN, {
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 5 }],
    });
    expect(control.statusCode, control.body).toBe(201);
    const controlId = (control.json() as { data: { id: string } }).data.id;
    // An unshared operator quote never expires (192 FR-006): the control is shared, as the quote is.
    await shareQuoteRequestForTest(h.app, controlId);
    const longAgo = new Date(Date.now() - 400 * 86_400_000);
    for (const id of [quote.id, controlId]) {
      await sql(`update "quote_requests" set "updated_at" = ?, "created_at" = ?, "expires_at" = ? where "id" = ?`, [longAgo, longAgo, longAgo, id]);
      await sql(`update "quote_request_events" set "created_at" = ? where "quote_request_id" = ?`, [longAgo, id]);
    }
    const [before] = await sql<Array<Record<string, unknown>>>(`select * from "quote_requests" where "id" = ?`, [quote.id]);
    const worker = (
      h.container.cradle as unknown as { quoteRequests: { handle(): { expiryWorker: { sweep(): Promise<{ expiredCount: number }> } } } }
    ).quoteRequests.handle().expiryWorker;
    const swept = await worker.sweep();
    expect(swept.expiredCount).toBeGreaterThanOrEqual(1);
    expect(await sql(`select "status" from "quote_requests" where "id" = ?`, [controlId])).toEqual([{ status: 'Expired' }]);
    expect(await sql(`select * from "quote_requests" where "id" = ?`, [quote.id])).toEqual([before]);
    expect(await sql(`select "id" from "quote_request_events" where "quote_request_id" = ? and "event_type" = 'expired'`, [quote.id])).toEqual([]);
  });
});
