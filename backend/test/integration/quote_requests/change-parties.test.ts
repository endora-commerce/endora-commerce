import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { makeAddress, makeOrganization } from '../related_payers/fixtures.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/199-quote-request-parties/` T029 — `PATCH /api/v1/admin/quote-requests/:id/parties`
 * (`quote_request.change_parties`, contracts/admin-api.md §3, research R-06) end to end:
 *
 * - US1-10: a draft's contact, and its branch to one whose candidates include the stored payer;
 *   a branch outside that payer is refused `different_customer`. R3-R3: the kept contact must
 *   stay valid for the new branch.
 * - US1-11: a shared quote's contact (a customer request before its first response too). The new
 *   contact gets exactly one `prepared` record, the previous contact none, and loses the quote
 *   unless they are the branch's Organization administrator. Payer and branch stay.
 * - US1-12: a draft's payer re-picked after its link was revoked.
 * - US1-19: an empty payer filled once, also on a shared quote: `parties-filled`, nobody told.
 * - US1-20, US1-24: after the customer's decision, or the operator's approval, refused `status`.
 * - US1-21: an inactive or head-office-without-roll-up contact refused on a shared quote.
 * - P7 = A (owner decision 2026-12-02): an `Approved` quote's head-office contact hands over to a
 *   branch member; branch → branch, head office → head office, `Canceled` and `Expired` refused.
 * - Hole 5: the customer's history shows the contact change without ids; never a fill.
 */
describe('Change parties (199 T029)', () => {
  let h: BackendServerHandle;
  const cookies: string[] = [];
  const ids = { head: '', a: '', b: '', a1: '', a2: '', aAdmin: '', b1: '', headRollup: '', headOther: '', headPlain: '' };
  const as: Record<string, Record<string, string>> = {};

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;
  const change = (id: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PATCH', url: `${QR}/${id}/parties`, cookies: ADMIN, payload });
  const row = async (id: string) =>
    (
      await sql<{ organization_id: string; customer_account_id: string; payer_organization_id: string | null; status: string; version: number }>(
        `select "organization_id", "customer_account_id", "payer_organization_id", "status", "version" from "quote_requests" where "id" = ?`,
        [id],
      )
    )[0]!;
  const events = async (id: string) =>
    sql<{ event_type: string; payload: Record<string, unknown> }>(
      `select "event_type", "payload" from "quote_request_events" where "quote_request_id" = ? and "event_type" in ('parties-changed', 'parties-filled') order by "created_at"`,
      [id],
    );
  /** The customers told `prepared` by a party change of `id`, distinct. */
  const preparedByChange = async (id: string) =>
    (
      await sql<{ recipient_id: string }>(
        `select distinct n."recipient_id" from "quote_request_notifications" n
           join "quote_request_events" e on e."id" = n."source_event_id"
          where n."quote_request_id" = ? and n."change" = 'prepared' and n."recipient_kind" = 'customer'
            and e."event_type" = 'parties-changed'`,
        [id],
      )
    ).map((r) => r.recipient_id);

  async function account(organizationId: string, label: string, extra: Record<string, unknown> = {}): Promise<string> {
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `199-cp-${label}-${randomUUID().slice(0, 8)}@change-parties.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: label,
      ...extra,
    });
    await em.persist(created).flush();
    const cookie = `stub-199-cp-${label}-${created.id.slice(0, 8)}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId: created.id, organizationId };
    cookies.push(cookie);
    as[created.id] = { b2b_session: cookie };
    return created.id;
  }

  async function branchUnderHead(label: string): Promise<string> {
    const id = await makeOrganization(h.em(), `199 cp ${label}`);
    await withSystemScope('199 change parties: a branch below the head office', () =>
      sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${id}/`, id]),
    );
    return id;
  }

  async function draft(organizationId: string, customerAccountId: string, extra: Record<string, unknown> = {}): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId,
        customerAccountId,
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
        ...extra,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  async function shared(organizationId: string, customerAccountId: string): Promise<string> {
    const id = await draft(organizationId, customerAccountId);
    const res = await h.app.inject({ method: 'POST', url: `${QR}/${id}/share`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return id;
  }

  const setRelatedPayers = async (value: boolean) => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value },
    });
    expect(res.statusCode, res.body).toBe(200);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    ids.head = await makeOrganization(h.em(), '199 cp head');
    ids.a = await branchUnderHead('A');
    ids.b = await branchUnderHead('B');
    ids.a1 = await account(ids.a, 'a1');
    ids.a2 = await account(ids.a, 'a2');
    ids.aAdmin = await account(ids.a, 'a-admin', { organizationRoleId: await predefinedRoleIdOf(h.em(), ids.a, 'administrator') });
    ids.b1 = await account(ids.b, 'b1');
    ids.headRollup = await account(ids.head, 'head-rollup', { subtreeRollupEnabled: true });
    ids.headOther = await account(ids.head, 'head-other', { subtreeRollupEnabled: true });
    ids.headPlain = await account(ids.head, 'head-plain');
    await setRelatedPayers(true);
    // The head office pays for both branches, through a payer link each (issue #3309).
    await makeAddress(h.em(), ids.head, 'billing');
    for (const branch of [ids.a, ids.b]) {
      const link = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${branch}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: ids.head },
      });
      expect(link.statusCode, link.body).toBe(201);
    }
  }, 180_000);

  afterAll(async () => {
    await setRelatedPayers(false);
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await teardownBackendServer(h);
  });

  it('US1-10: a draft’s contact and branch change, recorded, nobody told', async () => {
    const id = await draft(ids.a, ids.a1);
    const contact = await change(id, { customerAccountId: ids.a2 });
    expect(contact.statusCode, contact.body).toBe(200);
    const branch = await change(id, { organizationId: ids.b, customerAccountId: ids.b1 });
    expect(branch.statusCode, branch.body).toBe(200);
    expect(await row(id)).toMatchObject({ organization_id: ids.b, customer_account_id: ids.b1, payer_organization_id: ids.head });
    expect((await events(id)).map((e) => [e.event_type, e.payload])).toEqual([
      ['parties-changed', { type: 'parties-changed', contact: { before: ids.a1, after: ids.a2 } }],
      ['parties-changed', { type: 'parties-changed', contact: { before: ids.a2, after: ids.b1 }, branch: { before: ids.a, after: ids.b } }],
    ]);
    expect(await preparedByChange(id)).toEqual([]);
  });

  it('219 — the branch of a quote with a base, or with derived quotes, is fixed; its contact still changes (T020)', async () => {
    const sql = (statement: string, params: unknown[]) => h.em().fork().getConnection().execute(statement, params);
    for (const shape of ['with a base', 'with a derived quote', 'with a cancelled derived quote'] as const) {
      const base = await draft(ids.a, ids.a1);
      const derived = await draft(ids.a, ids.a1);
      await sql(`update "quote_requests" set "base_quote_request_id" = ? where "id" = ?`, [base, derived]);
      if (shape === 'with a cancelled derived quote') await sql(`update "quote_requests" set "status" = 'Canceled' where "id" = ?`, [derived]);
      const subject = shape === 'with a base' ? derived : base;
      const before = await row(subject);
      const res = await change(subject, { organizationId: ids.b, customerAccountId: ids.b1 });
      expect(res.statusCode, `${shape}: ${res.body}`).toBe(409);
      expect((res.json() as { error: { code: string } }).error.code).toBe('RFQ_BASE_QUOTE_ORGANIZATION_FIXED');
      expect(await row(subject)).toEqual(before);
      const contact = await change(subject, { customerAccountId: ids.a2 });
      expect(contact.statusCode, `${shape}: ${contact.body}`).toBe(200);
    }
  });

  it('US1-10: a branch whose candidates leave out the stored payer is refused different_customer; nothing changes', async () => {
    const id = await draft(ids.a, ids.a1, { payerOrganizationId: ids.a });
    const before = await row(id);
    const res = await change(id, { organizationId: ids.b, customerAccountId: ids.b1 });
    expect(res.statusCode, res.body).toBe(422);
    expect(errorOf(res)).toMatchObject({ code: 'RFQ_PAYER_NOT_CANDIDATE', details: { code: 'different_customer' } });
    expect(await row(id)).toEqual(before);
    expect(await events(id)).toEqual([]);
  });

  it('R3-R3: a branch change keeping a contact who is no member of the new branch is refused not_member', async () => {
    const id = await draft(ids.a, ids.a1);
    const res = await change(id, { organizationId: ids.b });
    expect(res.statusCode, res.body).toBe(409);
    expect(errorOf(res)).toMatchObject({ code: 'RFQ_SHARE_CUSTOMER_UNAVAILABLE', details: { code: 'not_member' } });
    expect((await row(id)).organization_id).toBe(ids.a);
  });

  it('US1-11: a shared quote’s contact — the new contact gets one prepared, the previous none and loses the quote; payer and branch stay', async () => {
    const id = await shared(ids.a, ids.a1);
    const res = await change(id, { customerAccountId: ids.a2 });
    expect(res.statusCode, res.body).toBe(200);
    expect(await preparedByChange(id)).toEqual([ids.a2]);

    expect((await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: as[ids.a1]! })).statusCode).toBe(404);
    expect((await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: as[ids.aAdmin]! })).statusCode).toBe(200);
    const mine = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: as[ids.a2]! });
    expect(mine.statusCode, mine.body).toBe(200);
    // Hole 5: "contact person changed", without ids.
    const visible = (mine.json() as { data: { events: Array<{ eventType: string; payload: Record<string, unknown> }> } }).data.events.filter(
      (e) => e.eventType.startsWith('parties-'),
    );
    expect(visible).toEqual([expect.objectContaining({ eventType: 'parties-changed', payload: { type: 'parties-changed' } })]);

    const branch = await change(id, { organizationId: ids.b, customerAccountId: ids.b1 });
    expect(errorOf(branch)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'shared' } });
    const payer = await change(id, { payerOrganizationId: ids.a });
    expect(errorOf(payer)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'payer_fixed' } });
  });

  it('US1-11: a customer request before its first response — the new contact gets one prepared, the previous none', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: as[ids.a1]!,
      payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { data: { id: string } }).data.id;
    const res = await change(id, { customerAccountId: ids.a2 });
    expect(res.statusCode, res.body).toBe(200);
    expect(await preparedByChange(id)).toEqual([ids.a2]);
  });

  it('US1-12: a draft whose payer link was revoked takes a payer from the current candidates, recorded', async () => {
    const payerId = await makeOrganization(h.em(), '199 cp payer');
    await makeAddress(h.em(), payerId, 'billing');
    const linked = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${ids.a}/related-payers`,
      cookies: ADMIN,
      payload: { payerOrganizationId: payerId },
    });
    expect(linked.statusCode, linked.body).toBe(201);
    const linkId = (linked.json() as { data: { id: string } }).data.id;
    try {
      const id = await draft(ids.a, ids.a1, { payerOrganizationId: payerId });
      const revoked = await h.app.inject({ method: 'POST', url: `/api/v1/admin/related-payers/links/${linkId}/revoke`, cookies: ADMIN, payload: {} });
      expect(revoked.statusCode, revoked.body).toBe(200);
      const res = await change(id, { payerOrganizationId: ids.head });
      expect(res.statusCode, res.body).toBe(200);
      expect((await events(id)).map((e) => e.payload)).toEqual([{ type: 'parties-changed', payer: { before: payerId, after: ids.head } }]);
      expect((await h.app.inject({ method: 'POST', url: `${QR}/${id}/share`, cookies: ADMIN })).statusCode).toBe(200);
    } finally {
      await h.app.inject({ method: 'POST', url: `/api/v1/admin/related-payers/links/${linkId}/revoke`, cookies: ADMIN, payload: {} });
    }
  });

  it('US1-19: an empty payer on a shared, fixed quote is filled once: parties-filled, nobody told, hidden from the customer', async () => {
    const id = await shared(ids.a, ids.a1);
    await sql(`update "quote_requests" set "payer_organization_id" = null where "id" = ?`, [id]);
    const fill = await change(id, { payerOrganizationId: ids.a });
    expect(fill.statusCode, fill.body).toBe(200);
    expect((await events(id)).map((e) => e.event_type)).toEqual(['parties-filled']);
    expect(await preparedByChange(id)).toEqual([]);
    const again = await change(id, { payerOrganizationId: ids.head });
    expect(errorOf(again)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'payer_fixed' } });

    const mine = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: as[ids.a1]! });
    expect(
      (mine.json() as { data: { events: Array<{ eventType: string }> } }).data.events.map((e) => e.eventType),
    ).not.toContain('parties-filled');
  });

  it('US1-20, US1-24: after the customer’s decision, the operator’s approval, a cancel, expiry or completion: refused status', async () => {
    for (const status of ['Approved', 'Canceled', 'Expired', 'Completed']) {
      const id = await shared(ids.a, ids.a1);
      await sql(`update "quote_requests" set "status" = ? where "id" = ?`, [status, id]);
      const res = await change(id, { customerAccountId: ids.a2 });
      expect(res.statusCode, `${status}: ${res.body}`).toBe(409);
      expect(errorOf(res)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'status' } });
      expect((await row(id)).customer_account_id).toBe(ids.a1);
    }
  });

  it('US1-21: a shared quote refuses an inactive contact and a head office without roll-up; the contact stays', async () => {
    const id = await shared(ids.a, ids.a1);
    const gone = await account(ids.a, 'gone');
    await sql(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [gone]);
    for (const [contact, token] of [
      [gone, 'inactive'],
      [ids.headPlain, 'no_rollup'],
    ] as const) {
      const res = await change(id, { customerAccountId: contact });
      expect(res.statusCode, `${token}: ${res.body}`).toBe(409);
      expect(errorOf(res)).toMatchObject({ code: 'RFQ_SHARE_CUSTOMER_UNAVAILABLE', details: { code: token } });
    }
    expect((await row(id)).customer_account_id).toBe(ids.a1);
    expect(await events(id)).toEqual([]);
  });

  describe('P7 = A — the Approved hand-over', () => {
    /**
     * Through the routes (fix round item 9): branch A's member submits, the operator sets the
     * contact on the pending request, prices the line and approves. Canceled and Expired are set
     * by SQL — states no route of this test reaches cheaply.
     */
    async function approvedFor(contact: string, status = 'Approved'): Promise<string> {
      const submitted = await h.app.inject({
        method: 'POST',
        url: '/api/v1/quote-requests',
        cookies: as[ids.a2]!,
        payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1 }] },
      });
      expect(submitted.statusCode, submitted.body).toBe(201);
      const id = (submitted.json() as { data: { id: string } }).data.id;
      if (contact !== ids.a2) expect((await change(id, { customerAccountId: contact })).statusCode).toBe(200);
      const priced = await h.app.inject({
        method: 'PATCH',
        url: `${QR}/${id}`,
        cookies: ADMIN,
        payload: { items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }] },
      });
      expect(priced.statusCode, priced.body).toBe(200);
      const approved = await h.app.inject({ method: 'POST', url: `${QR}/${id}/approve`, cookies: ADMIN, payload: {} });
      expect(approved.statusCode, approved.body).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'Approved', customer_account_id: contact });
      if (status !== 'Approved') await sql(`update "quote_requests" set "status" = ? where "id" = ?`, [status, id]);
      return id;
    }

    it('a head-office contact hands over to a branch member: parties-changed, prepared for them, still Approved', async () => {
      const id = await approvedFor(ids.headRollup);
      const eventsBefore = (await events(id)).length;
      const toldBefore = await preparedByChange(id);
      const refused = await h.app.inject({ method: 'POST', url: `${QR}/${id}/prepare-customer-basket`, cookies: ADMIN, payload: {} });
      expect(errorOf(refused)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'head_office_contact_basket' } });
      const res = await change(id, { customerAccountId: ids.a2 });
      expect(res.statusCode, res.body).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'Approved', customer_account_id: ids.a2, organization_id: ids.a });
      expect((await events(id)).slice(eventsBefore).map((e) => e.event_type)).toEqual(['parties-changed']);
      expect((await preparedByChange(id)).filter((r) => !toldBefore.includes(r))).toEqual([ids.a2]);
      // The basket the operator could not prepare for the head office (T031) is now theirs to prepare.
      const basket = await h.app.inject({ method: 'POST', url: `${QR}/${id}/prepare-customer-basket`, cookies: ADMIN, payload: {} });
      expect(basket.statusCode, basket.body).toBe(200);
    });

    /**
     * Decision D2 (checkpoint A): the hand-over opens for any stored contact that is not a branch
     * member — one whose account was deleted, or who moved out of the tree — not only for a
     * head-office account. The new contact must still be an eligible branch member.
     */
    it.each([
      ['whose account was deleted', 'deleted'],
      ['who left the tree', 'left'],
    ] as const)('a contact %s hands over to a branch member, and the basket is then theirs (D2)', async (_why, how) => {
      const leaving = await account(ids.a, `d2-${how}`);
      const id = await approvedFor(leaving);
      if (how === 'deleted') await sql(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [leaving]);
      // Moved to the sibling branch, with one of its roles (the role key is per Organization).
      else
        await sql(
          `update "customer_accounts" set "organization_id" = ?,
             "organization_role_id" = (select "id" from "organization_roles" where "organization_id" = ? order by "id" limit 1)
           where "id" = ?`,
          [ids.b, ids.b, leaving],
        );
      const refused = await h.app.inject({ method: 'POST', url: `${QR}/${id}/prepare-customer-basket`, cookies: ADMIN, payload: {} });
      expect(refused.statusCode, refused.body).toBe(409);
      expect(errorOf(refused)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'head_office_contact_basket' } });
      const res = await change(id, { customerAccountId: ids.a2 });
      expect(res.statusCode, res.body).toBe(200);
      expect(await row(id)).toMatchObject({ status: 'Approved', customer_account_id: ids.a2 });
      const basket = await h.app.inject({ method: 'POST', url: `${QR}/${id}/prepare-customer-basket`, cookies: ADMIN, payload: {} });
      expect(basket.statusCode, basket.body).toBe(200);
    });

    it('a contact who left still hands over only to an eligible branch member (D2)', async () => {
      const leaving = await account(ids.a, 'd2-left-head');
      const id = await approvedFor(leaving);
      await sql(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [leaving]);
      const res = await change(id, { customerAccountId: ids.headRollup });
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'status' } });
      expect((await row(id)).customer_account_id).toBe(leaving);
    });

    it.each([
      ['branch member → branch member', 'a1', 'a2', 'Approved'],
      ['head office → another head-office account', 'headRollup', 'headOther', 'Approved'],
      ['a Canceled quote', 'headRollup', 'a2', 'Canceled'],
      ['an Expired quote', 'headRollup', 'a2', 'Expired'],
    ] as const)('refuses %s (status)', async (_why, from, to, status) => {
      const id = await approvedFor(ids[from], status);
      const res = await change(id, { customerAccountId: ids[to] });
      expect(res.statusCode, res.body).toBe(409);
      expect(errorOf(res)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'status' } });
      expect((await row(id)).customer_account_id).toBe(ids[from]);
    });
  });
});
