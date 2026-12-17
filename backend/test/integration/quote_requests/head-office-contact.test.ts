import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { CustomerAccount, Organization } from '../../helpers/package-entities.js';
import { CUSTOMER_COOKIES } from '../../helpers/test-actors.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/199-quote-request-parties/` T030 (research R-05; FR-004b, FR-009a, FR-009b fallback B).
 *
 * A head-office contact holding roll-up lists, opens, accepts and rejects a branch quote, and gets
 * its `prepared` record. Converting it is refused (`head_office_contact`): `orders` places for the
 * caller's Organization (spike T003), so the branch converts. The roll-up exception is asserted
 * for the quote's contact only, as far as T003 found: another roll-up login of the tree still gets
 * 404, and so does every edit and resubmit by the contact.
 */
describe('A head-office contact on a branch quote (199 T030)', () => {
  let h: BackendServerHandle;
  const cookies: string[] = [];
  const ids = { head: '', branch: '', headContact: '', headOther: '', member: '' };
  const as: Record<string, Record<string, string>> = {};

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const inject = (method: 'GET' | 'POST' | 'PATCH', url: string, who: Record<string, string>, payload?: Record<string, unknown>) =>
    h.app.inject({ method, url, cookies: who, ...(payload ? { payload } : {}) });
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string; details?: { code?: string } } }).error;
  const prepared = async (id: string) =>
    (
      await sql<{ recipient_id: string }>(
        `select distinct "recipient_id" from "quote_request_notifications" where "quote_request_id" = ? and "change" = 'prepared' and "recipient_kind" = 'customer'`,
        [id],
      )
    ).map((row) => row.recipient_id);

  async function organization(name: string): Promise<string> {
    const em = h.em();
    const created = em.create(Organization, {
      name,
      taxId: `PL199HO${randomUUID().slice(0, 8)}`,
      status: 'active',
      vatStatus: 'vat_payer',
      registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
    });
    await em.persist(created).flush();
    await bindOrganizationsToFixtureChannelsSql(em, [created.id]);
    return created.id;
  }

  /** An account of `organizationId` behind a fresh cookie. */
  async function account(organizationId: string, label: string, extra: Record<string, unknown> = {}): Promise<string> {
    const em = h.em();
    const created = em.create(CustomerAccount, {
      organizationId,
      email: `199-ho-${label}-${randomUUID().slice(0, 8)}@head-office-contact.example`,
      passwordHash: 'x',
      firstName: '199',
      lastName: label,
      ...extra,
    });
    await em.persist(created).flush();
    const cookie = `stub-199-ho-${label}-${created.id.slice(0, 8)}`;
    CUSTOMER_COOKIES[cookie] = { customerAccountId: created.id, organizationId };
    cookies.push(cookie);
    as[created.id] = { b2b_session: cookie };
    return created.id;
  }

  /** A priced branch quote for `contact`, shared. */
  async function sharedQuote(contact: string): Promise<string> {
    const created = await inject('POST', QR, ADMIN, {
      organizationId: ids.branch,
      customerAccountId: contact,
      items: [{ productId: SEED_PRODUCT_101_ID, quantity: 1, agreedUnitPrice: 10 }],
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { data: { id: string } }).data.id;
    const shared = await inject('POST', `${QR}/${id}/share`, ADMIN);
    expect(shared.statusCode, shared.body).toBe(200);
    return id;
  }

  const revisionOf = async (id: string): Promise<number> =>
    Number((await sql<{ current_revision_number: number }>(`select "current_revision_number" from "quote_requests" where "id" = ?`, [id]))[0]!.current_revision_number);

  beforeAll(async () => {
    h = await setupBackendServer();
    ids.head = await organization('199 HO head');
    ids.branch = await organization('199 HO branch');
    await sql(`update "organizations" set "path" = ? where "id" = ?`, [`/${ids.head}/`, ids.head]);
    await sql(`update "organizations" set "parent_id" = ?, "path" = ? where "id" = ?`, [ids.head, `/${ids.head}/${ids.branch}/`, ids.branch]);
    ids.headContact = await account(ids.head, 'contact', { subtreeRollupEnabled: true });
    ids.headOther = await account(ids.head, 'other', { subtreeRollupEnabled: true });
    ids.member = await account(ids.branch, 'member');
  }, 180_000);

  afterAll(async () => {
    for (const cookie of cookies) delete CUSTOMER_COOKIES[cookie];
    await teardownBackendServer(h);
  });

  it('gets prepared, lists and opens the branch quote; another roll-up login of the tree lists it but cannot open it', async () => {
    const id = await sharedQuote(ids.headContact);
    expect(await prepared(id)).toEqual([ids.headContact]);

    const list = await inject('GET', '/api/v1/quote-requests', as[ids.headContact]!);
    expect(list.statusCode, list.body).toBe(200);
    expect((list.json() as { data: Array<{ id: string }> }).data.map((row) => row.id)).toContain(id);

    const detail = await inject('GET', `/api/v1/quote-requests/${id}`, as[ids.headContact]!);
    expect(detail.statusCode, detail.body).toBe(200);
    expect((detail.json() as { data: { organizationId: string } }).data.organizationId).toBe(ids.branch);

    // Not the contact: the roll-up exception stops at the requester (T003).
    expect((await inject('GET', `/api/v1/quote-requests/${id}`, as[ids.headOther]!)).statusCode).toBe(404);
  });

  it('serves the quote history to the head-office contact, and none of it to a buyer of another Organization (#2501)', async () => {
    const id = await sharedQuote(ids.headContact);
    const stored = await sql<{ id: string }>(`select "id" from "quote_request_events" where "quote_request_id" = ?`, [id]);
    expect(stored.length).toBeGreaterThan(0);

    const detail = await inject('GET', `/api/v1/quote-requests/${id}`, as[ids.headContact]!);
    expect(detail.statusCode, detail.body).toBe(200);
    const data = (detail.json() as { data: { events: Array<{ id: string; eventType: string }>; currentRevisionNumber: number } }).data;
    expect(data.events.map((event) => event.eventType)).toContain('shared');
    // Every event served is one of this quote's own rows.
    expect(stored.map((row) => row.id)).toEqual(expect.arrayContaining(data.events.map((event) => event.id)));
    expect(data.currentRevisionNumber).toBe(await revisionOf(id));

    const foreignOrg = await organization('2501 foreign buyer');
    const foreignBuyer = await account(foreignOrg, 'foreign', { subtreeRollupEnabled: true });
    const foreign = await inject('GET', `/api/v1/quote-requests/${id}`, as[foreignBuyer]!);
    const unknown = await inject('GET', `/api/v1/quote-requests/${randomUUID()}`, as[foreignBuyer]!);
    expect(unknown.statusCode).toBe(404);
    expect(foreign.statusCode).toBe(404);
    const withoutRequestId = (res: { json(): unknown }) => {
      const { requestId: _requestId, ...rest } = (res.json() as { error: Record<string, unknown> }).error;
      return rest;
    };
    expect(withoutRequestId(foreign)).toEqual(withoutRequestId(unknown));
    for (const row of stored) expect(foreign.body).not.toContain(row.id);
  });

  it('serves the quote lines to the head-office contact, and none of them to a buyer of another Organization (#2537)', async () => {
    const id = await sharedQuote(ids.headContact);
    const stored = await sql<{ id: string }>(`select "id" from "quote_request_items" where "quote_request_id" = ?`, [id]);
    expect(stored.length).toBeGreaterThan(0);

    const detail = await inject('GET', `/api/v1/quote-requests/${id}`, as[ids.headContact]!);
    expect(detail.statusCode, detail.body).toBe(200);
    const served = (detail.json() as { data: { items: Array<{ id: string }> } }).data.items.map((item) => item.id);
    expect(served.sort()).toEqual(stored.map((row) => row.id).sort());

    const foreignOrg = await organization('2537 foreign buyer');
    const foreignBuyer = await account(foreignOrg, 'foreign-lines', { subtreeRollupEnabled: true });
    const foreign = await inject('GET', `/api/v1/quote-requests/${id}`, as[foreignBuyer]!);
    const unknown = await inject('GET', `/api/v1/quote-requests/${randomUUID()}`, as[foreignBuyer]!);
    expect(unknown.statusCode).toBe(404);
    expect(foreign.statusCode).toBe(404);
    const withoutRequestId = (res: { json(): unknown }) => {
      const { requestId: _requestId, ...rest } = (res.json() as { error: Record<string, unknown> }).error;
      return rest;
    };
    expect(withoutRequestId(foreign)).toEqual(withoutRequestId(unknown));
    for (const row of stored) expect(foreign.body).not.toContain(row.id);
  });

  it('accepts the quote, and converting it is refused head_office_contact (fallback B)', async () => {
    const id = await sharedQuote(ids.headContact);
    const accepted = await inject('POST', `/api/v1/quote-requests/${id}/accept-revision`, as[ids.headContact]!, {
      expectedRevisionNumber: await revisionOf(id),
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect((accepted.json() as { data: { status: string } }).data.status).toBe('Approved');

    const convert = await inject('POST', `/api/v1/quote-requests/${id}/convert-to-order`, as[ids.headContact]!, {});
    expect(convert.statusCode, convert.body).toBe(409);
    expect(errorOf(convert)).toMatchObject({ code: 'RFQ_PARTY_CHANGE_NOT_ALLOWED', details: { code: 'head_office_contact' } });
  });

  it('converting a quote that is not approved answers its status first (fix round item 5)', async () => {
    const id = await sharedQuote(ids.headContact);
    const convert = await inject('POST', `/api/v1/quote-requests/${id}/convert-to-order`, as[ids.headContact]!, {});
    expect(convert.statusCode, convert.body).toBe(409);
    expect(errorOf(convert).code).toBe('RFQ_NOT_QUOTED');
  });

  it('rejects the quote', async () => {
    const id = await sharedQuote(ids.headContact);
    const rejected = await inject('POST', `/api/v1/quote-requests/${id}/reject-revision`, as[ids.headContact]!, {
      expectedRevisionNumber: await revisionOf(id),
    });
    expect(rejected.statusCode, rejected.body).toBe(200);
  });

  it('editing and resubmitting stay within the caller’s Organization: 404 (research R-06, T027)', async () => {
    const id = await sharedQuote(ids.headContact);
    expect((await inject('PATCH', `/api/v1/quote-requests/${id}`, as[ids.headContact]!, { headerNote: 'x' })).statusCode).toBe(404);
    expect((await inject('POST', `/api/v1/quote-requests/${id}/resubmit`, as[ids.headContact]!, {})).statusCode).toBe(404);
  });

  it('after a contact change to a branch member the previous head-office contact gets 404 and is told nothing', async () => {
    const id = await sharedQuote(ids.headContact);
    const changed = await inject('PATCH', `${QR}/${id}/parties`, ADMIN, { customerAccountId: ids.member });
    expect(changed.statusCode, changed.body).toBe(200);
    expect((await inject('GET', `/api/v1/quote-requests/${id}`, as[ids.headContact]!)).statusCode).toBe(404);
    const list = await inject('GET', '/api/v1/quote-requests', as[ids.headContact]!);
    expect((list.json() as { data: Array<{ id: string }> }).data.map((row) => row.id)).not.toContain(id);
    // The share told the head-office contact; the change tells the new contact alone.
    expect((await prepared(id)).sort()).toEqual([ids.headContact, ids.member].sort());
    const byChange = await sql<{ recipient_id: string }>(
      `select distinct n."recipient_id" from "quote_request_notifications" n
         join "quote_request_events" e on e."id" = n."source_event_id"
        where n."quote_request_id" = ? and n."change" = 'prepared' and e."event_type" = 'parties-changed'`,
      [id],
    );
    expect(byChange.map((r) => r.recipient_id)).toEqual([ids.member]);
  });

  it('a head-office contact who lost roll-up no longer opens it', async () => {
    const id = await sharedQuote(ids.headContact);
    await sql(`update "customer_accounts" set "subtree_rollup_enabled" = false where "id" = ?`, [ids.headContact]);
    try {
      expect((await inject('GET', `/api/v1/quote-requests/${id}`, as[ids.headContact]!)).statusCode).toBe(404);
    } finally {
      await sql(`update "customer_accounts" set "subtree_rollup_enabled" = true where "id" = ?`, [ids.headContact]);
    }
  });
});
