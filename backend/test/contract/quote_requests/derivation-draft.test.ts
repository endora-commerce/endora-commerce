import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { adminQuoteRequestDerivationDraftSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID } from '../../helpers/seed-catalog.js';
import { ADMIN_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { AdminRole, AdminUser, CustomerAccount, Organization, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { deepStrict, disagreements } from '../../helpers/strict-schema.js';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { ensureSalesChannel } from '../../helpers/sales-channel-fixtures.js';
import { addOrganizationChannels } from '../../helpers/sales-channel-access.js';
import { setupVisibilityLinesFixture } from '../../helpers/visibility-lines-fixture.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const NONE_ID = '00000000-0000-4000-8000-0000002190c1';
const REP_ID = '00000000-0000-4000-8000-0000002190c2';
const OTHER_REP_ID = '00000000-0000-4000-8000-0000002190c3';
const REP = { b2b_session: `stub-219-draft-rep-${Date.now()}` };
const WITHOUT_HANDLE = { b2b_session: `stub-219-draft-none-${Date.now()}` };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/219-quote-base-document/` T015 (FR-001, FR-002, FR-004, FR-008, FR-010, FR-043,
 * contracts/admin-api.md §1) — `GET …/:id/derivation-draft`, the prefill of a quote based on another.
 * It copies what the base carries, never a proposed price; offers no contact, payer or channel that
 * is no longer usable; leaves out a line whose product is gone or hidden from the caller by product
 * visibility rules and names it, keeps an archived one; answers an unknown and an out-of-reach id
 * alike, and writes nothing.
 */
describe('GET /api/v1/admin/quote-requests/:id/derivation-draft', () => {
  let h: BackendServerHandle;
  let base: string;
  let elsewhere: string;

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  const draft = (id: string, cookies: Record<string, string> = ADMIN) =>
    h.app.inject({ method: 'GET', url: `${QR}/${id}/derivation-draft`, cookies });

  beforeAll(async () => {
    h = await setupBackendServer();
    await ensureAdminWithRole(h, NONE_ID, 'quote_draft_none', ['orders:read']);
    ADMIN_COOKIES[WITHOUT_HANDLE.b2b_session] = { adminUserId: NONE_ID };
    // A representative of the test Organization; `elsewhere` is another representative's.
    const em = h.em().fork();
    let role = await em.findOne(AdminRole, { code: 'sales_representative' });
    if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: ['rfqs:handle'] });
    else role.permissions = Array.from(new Set([...role.permissions, 'rfqs:handle']));
    await em.persist(role).flush();
    for (const id of [REP_ID, OTHER_REP_ID]) {
      if (await em.findOne(AdminUser, { id })) continue;
      em.create(AdminUser, { id, email: `219-draft-${id.slice(-4)}@scope.local`, passwordHash: 'x'.repeat(60), adminRoleId: role.id, firstName: '219', lastName: 'rep' });
    }
    await em.flush();
    ADMIN_COOKIES[REP.b2b_session] = { adminUserId: REP_ID };
    const other = em.create(Organization, {
      name: '219 draft elsewhere',
      taxId: `PL219D${String(Date.now()).slice(-7)}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: 'ul. Testowa 1', city: 'Warszawa', postalCode: '00-100', country: 'PL' },
    });
    await em.persist(other).flush();
    elsewhere = other.id;
    await em
      .persist([
        em.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: REP_ID }),
        em.create(OrganizationSalesRepAssignment, { organizationId: elsewhere, adminUserId: OTHER_REP_ID }),
      ])
      .flush();
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        headerNote: 'Deliver to the north gate',
        groups: [{ key: 'floor', name: 'Ground floor' }],
        items: [
          { productId: SEED_PRODUCT_101_ID, quantity: 4, agreedUnitPrice: 12.5, lineNote: 'blue', lineDescription: 'Bolts', groupKey: 'floor' },
          { productId: SEED_PRODUCT_102_ID, quantity: 2, agreedUnitPrice: 7 },
        ],
        separators: [{ title: 'Fixings', groupKey: 'floor', lineIndex: 0 }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    base = (res.json() as { data: { id: string } }).data.id;
    // A customer's proposal on a line, which the draft must never carry.
    await sql(`update "quote_request_items" set "desired_unit_price" = 9.99 where "quote_request_id" = ? and "product_id" = ?`, [
      base,
      SEED_PRODUCT_102_ID,
    ]);
  }, 120_000);
  afterAll(async () => {
    delete ADMIN_COOKIES[WITHOUT_HANDLE.b2b_session];
    delete ADMIN_COOKIES[REP.b2b_session];
    await sql(`delete from "organization_sales_rep_assignments" where "admin_user_id" in (?, ?)`, [REP_ID, OTHER_REP_ID]);
    await teardownBackendServer(h);
  });

  it('copies the parties, currency, note and lines; answers the strict schema; the default closes an open base', async () => {
    const res = await draft(base);
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: Record<string, unknown> }).data;
    expect(disagreements(deepStrict(adminQuoteRequestDerivationDraftSchema), data)).toEqual([]);
    expect(data).toMatchObject({
      organizationId: TEST_ORGANIZATION_ID,
      customerAccountId: TEST_CUSTOMER_ID,
      headerNote: 'Deliver to the north gate',
      groups: [{ key: 'g1', name: 'Ground floor' }],
      separators: [{ title: 'Fixings', groupKey: 'g1', lineIndex: 0 }],
      leftOutLines: [],
      baseQuoteOnShareDefault: 'close',
    });
    const lines = data['lines'] as Array<Record<string, unknown>>;
    expect(lines.map((line) => [line['productId'], line['quantity'], line['agreedUnitPrice'], line['groupKey']])).toEqual([
      [SEED_PRODUCT_101_ID, 4, 12.5, 'g1'],
      [SEED_PRODUCT_102_ID, 2, 7, null],
    ]);
    expect(lines[0]).toMatchObject({ lineNote: 'blue', lineDescription: 'Bolts' });
    expect(res.body).not.toMatch(/desiredUnitPrice|customerProposedUnitPrice|9\.99|expiresAt|expiresInDays/);
  });

  it("never copies the customer's remarks, also after the operator priced the lines; copies the note once the operator wrote it", async () => {
    const asked = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: { b2b_session: 'stub-customer-session' },
      payload: { headerNote: 'Please call before noon', items: [{ productId: SEED_PRODUCT_101_ID, quantity: 5 }] },
    });
    expect(asked.statusCode, asked.body).toBe(201);
    const { id } = (asked.json() as { data: { id: string } }).data;
    const copied = async () => ((await draft(id)).json() as { data: { headerNote: string | null } }).data.headerNote;
    const modify = async (payload: Record<string, unknown>) => {
      const res = await h.app.inject({ method: 'PATCH', url: `${QR}/${id}`, cookies: ADMIN, payload });
      expect(res.statusCode, res.body).toBe(200);
    };
    expect(await copied()).toBeNull();
    // The screen sends the note back as it stands with every save.
    await modify({ headerNote: 'Please call before noon', items: [{ productId: SEED_PRODUCT_101_ID, quantity: 5, agreedUnitPrice: 11 }] });
    expect(await copied()).toBeNull();
    await modify({ headerNote: 'Delivery within two weeks' });
    expect(await copied()).toBe('Delivery within two weeks');
  });

  it('leaves out a line whose product is gone and names it; a separator before it moves to the next line', async () => {
    const gone = randomUUID();
    const itemId = randomUUID();
    await sql(
      `insert into "quote_request_items" ("id","quote_request_id","product_id","product_name","quantity","line_currency","position","group_id","created_at","updated_at")
       select ?, ?, ?, 'Withdrawn widget', 1, "currency", 0, (select "id" from "quote_request_item_groups" where "quote_request_id" = ? limit 1), now(), now()
         from "quote_requests" where "id" = ?`,
      [itemId, base, gone, base, base],
    );
    // The separator now heads the withdrawn line, the second of its group.
    await sql(`update "quote_request_separators" set "line_index" = 1 where "quote_request_id" = ?`, [base]);
    try {
      const data = (await draft(base)).json() as { data: { lines: Array<{ productId: string }>; leftOutLines: unknown[]; separators: unknown[] } };
      expect(data.data.lines.map((line) => line.productId)).not.toContain(gone);
      expect(data.data.leftOutLines).toEqual([{ productName: 'Withdrawn widget', variantLabel: null }]);
      // No remaining line follows it in its group: it moves to the group's end.
      expect(data.data.separators).toEqual([{ title: 'Fixings', groupKey: 'g1', lineIndex: 1 }]);
    } finally {
      await sql(`update "quote_request_separators" set "line_index" = 0 where "quote_request_id" = ?`, [base]);
      await sql(`delete from "quote_request_items" where "id" = ?`, [itemId]);
    }
  });

  it('answers for every status, shared or not; a closed base offers no choice', async () => {
    const statuses = ['Created from admin', 'Pending', 'Approved', 'Completed', 'Canceled', 'Expired', 'Superseded'] as const;
    for (const shared of [false, true]) {
      for (const status of statuses) {
        await sql(`update "quote_requests" set "status" = ?, "shared_with_customer" = ? where "id" = ?`, [status, shared, base]);
        const res = await draft(base);
        expect(res.statusCode, `${status} ${shared}`).toBe(200);
        const open = ['Created from admin', 'Pending', 'Approved'].includes(status);
        expect((res.json() as { data: { baseQuoteOnShareDefault: string | null } }).data.baseQuoteOnShareDefault).toBe(open ? 'close' : null);
      }
    }
    await sql(`update "quote_requests" set "status" = 'Created from admin', "shared_with_customer" = false where "id" = ?`, [base]);
  });

  it('an unknown, a malformed and an out-of-reach id answer the same 404; 403 without rfqs:handle', async () => {
    const unknown = await draft(randomUUID());
    const malformed = await draft('not-a-uuid');
    expect(unknown.statusCode).toBe(404);
    expect(malformed.statusCode).toBe(404);
    const strip = (body: string) => body.replace(/"requestId":"[^"]*"/, '');
    expect(strip(malformed.body)).toBe(strip(unknown.body));
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [elsewhere, base]);
    try {
      const out = await draft(base, REP);
      expect(out.statusCode, out.body).toBe(404);
      expect(strip(out.body)).toBe(strip((await draft(randomUUID(), REP)).body));
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [TEST_ORGANIZATION_ID, base]);
    }
    expect((await draft(base, REP)).statusCode).toBe(200);
    expect((await draft(base, WITHOUT_HANDLE)).statusCode).toBe(403);
  });

  it('writes nothing: no quote, no event, no version', async () => {
    const snapshot = async () =>
      sql(
        `select (select count(*)::int from "quote_requests") as quotes,
                (select count(*)::int from "quote_request_events") as events,
                (select "version" from "quote_requests" where "id" = ?) as version`,
        [base],
      );
    const before = await snapshot();
    await draft(base);
    expect(await snapshot()).toEqual(before);
  });

  it('a contact, payer or channel no longer usable is offered as null; each usable one is kept', async () => {
    const em = h.em().fork();
    const contact = em.create(CustomerAccount, {
      organizationId: TEST_ORGANIZATION_ID,
      email: `219-draft-contact-${randomUUID().slice(0, 8)}@scope.local`,
      passwordHash: 'x',
      firstName: '219',
      lastName: 'contact',
    });
    await em.persist(contact).flush();
    const channel = await ensureSalesChannel(em, `s219-draft-${String(Date.now()).slice(-6)}`);
    await addOrganizationChannels(h, TEST_ORGANIZATION_ID, [channel.code]);
    const [stored] = await sql<Array<{ customer_account_id: string; payer_organization_id: string | null; sales_channel_id: string | null }>>(
      `select "customer_account_id", "payer_organization_id", "sales_channel_id" from "quote_requests" where "id" = ?`,
      [base],
    );
    const offered = async () =>
      ((await draft(base)).json() as { data: { customerAccountId: string | null; payerOrganizationId: string | null; salesChannelId: string | null } })
        .data;
    await sql(`update "quote_requests" set "customer_account_id" = ?, "payer_organization_id" = ?, "sales_channel_id" = ? where "id" = ?`, [
      contact.id,
      TEST_ORGANIZATION_ID,
      channel.id,
      base,
    ]);
    try {
      // Usable: the live contact, the branch paying for itself, an active channel of the Organization.
      expect(await offered()).toMatchObject({ customerAccountId: contact.id, payerOrganizationId: TEST_ORGANIZATION_ID, salesChannelId: channel.id });

      await sql(`update "customer_accounts" set "blocked_at" = now() where "id" = ?`, [contact.id]);
      await sql(`update "quote_requests" set "payer_organization_id" = ? where "id" = ?`, [elsewhere, base]);
      await sql(`update "sales_channels" set "active" = false, "status" = 'inactive' where "id" = ?`, [channel.id]);
      const data = await offered();
      expect(data).toMatchObject({ customerAccountId: null, payerOrganizationId: null, salesChannelId: null });
      // The Organization is the base's whatever else is offered.
      expect((await draft(base)).json()).toMatchObject({ data: { organizationId: TEST_ORGANIZATION_ID } });
    } finally {
      await sql(`update "sales_channels" set "active" = true, "status" = 'active' where "id" = ?`, [channel.id]);
      await sql(`update "quote_requests" set "customer_account_id" = ?, "payer_organization_id" = ?, "sales_channel_id" = ? where "id" = ?`, [
        stored!.customer_account_id,
        stored!.payer_organization_id,
        stored!.sales_channel_id,
        base,
      ]);
    }
  });

  it('keeps a line whose product is archived; the save refuses it later, as today', async () => {
    const [product] = await sql<Array<{ archived_at: Date | null }>>(`select "archived_at" from "products" where "id" = ?`, [SEED_PRODUCT_102_ID]);
    await sql(`update "products" set "archived_at" = now() where "id" = ?`, [SEED_PRODUCT_102_ID]);
    try {
      const data = (await draft(base)).json() as { data: { lines: Array<{ productId: string }>; leftOutLines: unknown[] } };
      expect(data.data.lines.map((line) => line.productId)).toEqual([SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID]);
      expect(data.data.leftOutLines).toEqual([]);
    } finally {
      await sql(`update "products" set "archived_at" = ? where "id" = ?`, [product!.archived_at, SEED_PRODUCT_102_ID]);
    }
  });

  it('leaves out and names a line hidden from the caller by product visibility rules; the platform administrator keeps it', async () => {
    const fx = await setupVisibilityLinesFixture(h);
    try {
      const [hidden] = await sql<Array<{ product_name: string }>>(
        `select "product_name" from "quote_request_items" where "quote_request_id" = ? and "product_id" = ?`,
        [base, SEED_PRODUCT_102_ID],
      );
      const res = await draft(base, fx.restricted.cookies);
      expect(res.statusCode, res.body).toBe(200);
      const data = (res.json() as { data: { lines: Array<{ productId: string }>; leftOutLines: unknown[] } }).data;
      expect(data.lines.map((line) => line.productId)).toEqual([SEED_PRODUCT_101_ID]);
      expect(data.leftOutLines).toEqual([{ productName: hidden!.product_name, variantLabel: null }]);
      const unrestricted = (await draft(base)).json() as { data: { lines: Array<{ productId: string }>; leftOutLines: unknown[] } };
      expect(unrestricted.data.lines.map((line) => line.productId)).toEqual([SEED_PRODUCT_101_ID, SEED_PRODUCT_102_ID]);
      expect(unrestricted.data.leftOutLines).toEqual([]);
    } finally {
      await fx.teardown();
    }
  }, 5 * 60_000);
});
