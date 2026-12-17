import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { ADMIN_COOKIES, OTHER_TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedOtherTestOrganization } from '../../helpers/seed-organizations.js';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { AdminRole, AdminUser, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';

const ADMIN = { b2b_session: 'stub-admin-session' };
const QR = '/api/v1/admin/quote-requests';

/**
 * `specs/213-quote-base-document/` T030 (FR-053, FR-040; contracts/admin-api.md §3) — changing a
 * derived draft's choice for its base quote: `PUT /api/v1/admin/quote-requests/:id/base-quote-choice`,
 * the Command `quote_request.set_base_quote_choice`. Every refusal of the contract writes nothing; a
 * base out of the caller's reach answers the unknown id's `404`, so neither its existence nor its status
 * is told. The change bumps the version, writes no revision and no history entry, and is audited.
 */
describe('PUT /admin/quote-requests/:id/base-quote-choice', () => {
  let h: BackendServerHandle;
  const stamp = Date.now();
  const REP_SESSION = `stub-213-choice-rep-${stamp}`;
  const REP = { b2b_session: REP_SESSION };
  const NONE_ID = '00000000-0000-4000-8000-0000002130c1';
  const NONE_SESSION = `stub-213-choice-none-${stamp}`;

  const sql = <T = unknown>(statement: string, params: unknown[] = []): Promise<T> =>
    h.em().fork().getConnection().execute(statement, params) as Promise<T>;
  const put = (id: string, payload: unknown, options: { cookies?: Record<string, string>; ifMatch?: number } = {}) =>
    h.app.inject({
      method: 'PUT',
      url: `${QR}/${id}/base-quote-choice`,
      cookies: options.cookies ?? ADMIN,
      payload: payload as Record<string, unknown>,
      ...(options.ifMatch === undefined ? {} : { headers: { 'if-match': `"${options.ifMatch}"` } }),
    });
  const snapshot = async (id: string) => ({
    row: await sql(`select "base_quote_on_share", "version", "updated_at" from "quote_requests" where "id" = ?`, [id]),
    revisions: await sql(`select "id" from "quote_request_revisions" where "quote_request_id" = ? order by "id"`, [id]),
    events: await sql(`select "id" from "quote_request_events" where "quote_request_id" = ? order by "id"`, [id]),
    audits: await sql(`select "id" from "audit_log_entries" where "object_id" = ? and "action" = 'quote_request.set_base_quote_choice'`, [id]),
  });
  const errorOf = (res: { json(): unknown }) => (res.json() as { error: { code: string } }).error.code;

  async function quote(base?: string, extra: Record<string, unknown> = {}): Promise<string> {
    const line = base
      ? (await sql<Array<{ id: string }>>(`select "id" from "quote_request_items" where "quote_request_id" = ? order by "position"`, [base]))[0]
      : undefined;
    const res = await h.app.inject({
      method: 'POST',
      url: QR,
      cookies: ADMIN,
      payload: {
        organizationId: TEST_ORGANIZATION_ID,
        customerAccountId: TEST_CUSTOMER_ID,
        ...(base ? { baseQuoteRequestId: base } : {}),
        items: [{ productId: SEED_PRODUCT_101_ID, quantity: 2, agreedUnitPrice: 9, ...(line ? { baseLineId: line.id } : {}) }],
        ...extra,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestOrganization(h.em().fork());
    await ensureAdminWithRole(h, NONE_ID, 'quote_choice_none', ['orders:read']);
    ADMIN_COOKIES[NONE_SESSION] = { adminUserId: NONE_ID };
    const em = h.orm.em.fork();
    let role = await em.findOne(AdminRole, { code: 'sales_representative' });
    const grants = ['rfqs:handle', 'customers:read'];
    if (!role) role = em.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: grants });
    else role.permissions = Array.from(new Set([...role.permissions, ...grants]));
    await em.persist(role).flush();
    const user = (label: string) =>
      em.create(AdminUser, { email: `213-choice-${label}-${stamp}@scope.local`, passwordHash: 'x'.repeat(60), adminRoleId: role.id, firstName: '213', lastName: label });
    const rep = user('rep');
    const colleague = user('colleague');
    await em.persist([rep, colleague]).flush();
    await em
      .persist([
        em.create(OrganizationSalesRepAssignment, { organizationId: TEST_ORGANIZATION_ID, adminUserId: rep.id }),
        em.create(OrganizationSalesRepAssignment, { organizationId: OTHER_TEST_ORGANIZATION_ID, adminUserId: colleague.id }),
      ])
      .flush();
    ADMIN_COOKIES[REP_SESSION] = { adminUserId: rep.id };
  }, 120_000);
  afterAll(async () => {
    delete ADMIN_COOKIES[REP_SESSION];
    delete ADMIN_COOKIES[NONE_SESSION];
    await teardownBackendServer(h);
  });

  it('changes the choice: answers the detail, bumps the version, writes no revision and no history entry, and is audited', async () => {
    const a = await quote();
    const b = await quote(a);
    const before = await snapshot(b);
    const { version } = (before.row as Array<{ version: number }>)[0]!;
    const res = await put(b, { onShare: 'keep_open' }, { ifMatch: version });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['etag']).toBe(`"${version + 1}"`);
    expect((res.json() as { data: { baseQuoteOnShare: string; version: number } }).data).toMatchObject({ baseQuoteOnShare: 'keep_open', version: version + 1 });
    const after = await snapshot(b);
    expect(after.row).toMatchObject([{ base_quote_on_share: 'keep_open', version: version + 1 }]);
    expect(after.revisions).toEqual(before.revisions);
    expect(after.events).toEqual(before.events);
    expect(after.audits).toHaveLength(1);
    const [entry] = await sql<Array<{ state_before: unknown; state_after: unknown }>>(
      `select "state_before", "state_after" from "audit_log_entries" where "object_id" = ? and "action" = 'quote_request.set_base_quote_choice'`,
      [b],
    );
    expect(entry).toMatchObject({ state_before: { baseQuoteOnShare: 'close', version }, state_after: { baseQuoteOnShare: 'keep_open', version: version + 1 } });
    // Back again, without If-Match.
    expect((await put(b, { onShare: 'close' })).statusCode).toBe(200);
  });

  it('refuses each case of the contract and writes nothing', async () => {
    const a = await quote();
    const refused = async (id: string, payload: unknown, status: number, code: string, options: { ifMatch?: number; cookies?: Record<string, string> } = {}) => {
      const before = await snapshot(id);
      const res = await put(id, payload, options);
      expect(res.statusCode, res.body).toBe(status);
      expect(errorOf(res)).toBe(code);
      expect(await snapshot(id)).toEqual(before);
    };
    // Unknown, malformed.
    await refused(randomUUID(), { onShare: 'close' }, 404, 'NOT_FOUND');
    // B shared.
    const shared = await quote(a, { baseQuoteOnShare: 'keep_open' });
    expect((await h.app.inject({ method: 'POST', url: `${QR}/${shared}/share`, cookies: ADMIN, payload: {} })).statusCode).toBe(200);
    await refused(shared, { onShare: 'close' }, 409, 'RFQ_ALREADY_SHARED');
    // B not an open draft.
    const cancelled = await quote(a);
    expect((await h.app.inject({ method: 'POST', url: `${QR}/${cancelled}/cancel`, cookies: ADMIN, payload: {} })).statusCode).toBe(200);
    await refused(cancelled, { onShare: 'keep_open' }, 409, 'RFQ_NOT_QUOTED');
    // No base.
    const plain = await quote();
    await refused(plain, { onShare: 'close' }, 409, 'RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE');
    // A closed.
    const late = await quote(a);
    await sql(`update "quote_requests" set "status" = 'Canceled' where "id" = ?`, [a]);
    try {
      await refused(late, { onShare: 'keep_open' }, 409, 'RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE');
    } finally {
      await sql(`update "quote_requests" set "status" = 'Created from admin' where "id" = ?`, [a]);
    }
    // Stale If-Match.
    const stale = await quote(a);
    await refused(stale, { onShare: 'keep_open' }, 409, 'VERSION_CONFLICT', { ifMatch: 999 });
    // Strict body.
    const res = await put(stale, { onShare: 'close', extra: true });
    expect(res.statusCode).toBe(400);
    expect((await put(stale, { onShare: 'sometimes' })).statusCode).toBe(400);
  });

  it('403 without rfqs:handle', async () => {
    const a = await quote();
    const b = await quote(a);
    const res = await put(b, { onShare: 'keep_open' }, { cookies: { b2b_session: NONE_SESSION } });
    expect(res.statusCode).toBe(403);
  });

  it('a base out of the caller’s reach is the unknown id’s 404, whatever its status', async () => {
    const a = await quote();
    const b = await quote(a);
    await sql(`update "quote_requests" set "organization_id" = ? where "id" = ?`, [OTHER_TEST_ORGANIZATION_ID, a]);
    try {
      for (const status of ['Created from admin', 'Canceled']) {
        await sql(`update "quote_requests" set "status" = ? where "id" = ?`, [status, a]);
        const before = await snapshot(b);
        const hidden = await put(b, { onShare: 'keep_open' }, { cookies: REP });
        const unknown = await put(randomUUID(), { onShare: 'keep_open' }, { cookies: REP });
        expect(hidden.statusCode, hidden.body).toBe(404);
        const normalise = (body: string) => body.replace(/"(requestId|traceId)":"[^"]*"/g, '"$1":"-"');
        expect(normalise(hidden.body)).toBe(normalise(unknown.body));
        expect(await snapshot(b)).toEqual(before);
      }
    } finally {
      await sql(`update "quote_requests" set "organization_id" = ?, "status" = 'Created from admin' where "id" = ?`, [TEST_ORGANIZATION_ID, a]);
    }
  });
});
