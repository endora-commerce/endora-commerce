import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, companyJoinRequestListResponseSchema, companyJoinRequestViewSchema } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { joinRequestFixtures } from './join-request-fixtures.js';

/**
 * `specs/191-membership-join-requests/` T057 (FR-060 – FR-063, FR-092;
 * `contracts/storefront-api.md` §3) — a company administrator's requests:
 *
 * - the list holds only the caller's company's requests routed to its
 *   administrators, `pending` oldest first, `decided` the last 90 days;
 * - a member without the *Administrator* role is `403 FORBIDDEN`;
 * - a request of another Organization, or routed to the operator, is `404`;
 * - approve with a role of another Organization is `404`; approve and reject
 *   run as the administrator;
 * - the members list carries `pendingJoinRequestCount`.
 */
describe('company administrators decide join requests (191 WP-5, T057)', () => {
  let h: BackendServerHandle;
  const f = joinRequestFixtures(() => h);
  const as = (cookie: string) => ({ cookies: { b2b_session: cookie } });
  const list = (cookie: string, query = '') =>
    h.app.inject({ method: 'GET', url: `/api/v1/organizations/mine/join-requests${query}`, ...as(cookie) });
  const approve = (cookie: string, id: string, payload: object) =>
    h.app.inject({ method: 'POST', url: `/api/v1/organizations/mine/join-requests/${id}/approve`, ...as(cookie), payload });
  const reject = (cookie: string, id: string, payload: object) =>
    h.app.inject({ method: 'POST', url: `/api/v1/organizations/mine/join-requests/${id}/reject`, ...as(cookie), payload });

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('lists the company’s pending requests oldest first, with the registrant', async () => {
    const c = await f.company();
    const other = await f.company('Other');
    const first = await f.registrant();
    const second = await f.registrant();
    const elsewhere = await f.registrant();
    const a = await f.request(first.id, c.company.id, 'first');
    const b = await f.request(second.id, c.company.id);
    await f.request(elsewhere.id, other.company.id);

    const res = await list(c.administrator);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const page = companyJoinRequestListResponseSchema.parse(res.json());
    expect(page.data.map((row) => row.id)).toEqual([a.id, b.id]);
    expect(page.meta).toEqual({ page: 1, pageSize: 20, total: 2 });
    expect(page.data[0]).toMatchObject({
      state: 'pending',
      note: 'first',
      placement: null,
      grantedRole: null,
      registrant: { customerAccountId: first.id, email: first.email, firstName: 'Reg', lastName: 'Istrant' },
    });

    const members = await h.app.inject({ method: 'GET', url: '/api/v1/organizations/mine/members', ...as(c.administrator) });
    expect(members.statusCode, members.body).toBe(200);
    expect(members.json().pendingJoinRequestCount).toBe(2);
  });

  it('refuses a member without the Administrator role with 403 FORBIDDEN', async () => {
    const c = await f.company();
    const res = await list(c.member);
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: ERROR_CODES.FORBIDDEN } });
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);
    const refused = await approve(c.member, request.id, { expectedVersion: 1 });
    expect(refused.statusCode).toBe(403);
  });

  it('answers 404 for another Organization’s request and for one routed to the operator', async () => {
    const c = await f.company();
    const other = await f.company('Other');
    const registrant = await f.registrant();
    const foreign = await f.request(registrant.id, other.company.id);
    for (const res of [
      await approve(c.administrator, foreign.id, { expectedVersion: 1 }),
      await reject(c.administrator, foreign.id, { expectedVersion: 1 }),
    ]) {
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json()).toMatchObject({ error: { code: ERROR_CODES.NOT_FOUND } });
    }

    const routed = await f.registrant();
    const request = await f.request(routed.id, c.company.id);
    await f.sql(`update "organization_join_requests" set "routing" = 'operator', "operator_reason" = 'setting' where "id" = ?`, [request.id]);
    expect((await approve(c.administrator, request.id, { expectedVersion: 1 })).statusCode).toBe(404);
    expect((await list(c.administrator)).json().data.map((row: { id: string }) => row.id)).not.toContain(request.id);
  });

  it('approves into the company with its Member by default, as the administrator', async () => {
    const c = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);

    const res = await approve(c.administrator, request.id, { expectedVersion: request.version });
    expect(res.statusCode, res.body).toBe(200);
    const view = companyJoinRequestViewSchema.parse(res.json().data);
    expect(view).toMatchObject({
      state: 'approved',
      decidedByKind: 'organization_administrator',
      placement: { isTarget: true, organization: { id: c.company.id, name: c.company.name } },
      grantedRole: { kind: 'member' },
    });

    const [account] = await f.sql<Array<{ organization_id: string; organization_role_id: string }>>(
      `select "organization_id", "organization_role_id" from "customer_accounts" where "id" = ?`,
      [registrant.id],
    );
    expect(account).toEqual({ organization_id: c.company.id, organization_role_id: await predefinedRoleIdOf(h.em().fork(), c.company.id, 'member') });
    const [entry] = await h.em().fork().find(AuditLogEntry, { objectType: 'organization_join_request', objectId: request.id, action: 'organization.join_request.approve' });
    expect(entry!.actorCustomerAccountId).toBe(c.administratorId);

    const decided = await list(c.administrator, '?state=decided');
    expect(decided.json().data.map((row: { id: string }) => row.id)).toContain(request.id);
    expect((await list(c.administrator)).json().data.map((row: { id: string }) => row.id)).not.toContain(request.id);
  });

  it('answers 404 for a role of another Organization and 409 for a stale version', async () => {
    const c = await f.company();
    const other = await f.company('Other');
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);

    const foreignRole = await predefinedRoleIdOf(h.em().fork(), other.company.id, 'member');
    const res = await approve(c.administrator, request.id, { organizationRoleId: foreignRole, expectedVersion: request.version });
    expect(res.statusCode, res.body).toBe(404);

    const stale = await approve(c.administrator, request.id, { expectedVersion: request.version + 1 });
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json()).toMatchObject({ error: { code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_DECIDED } });

    const [row] = await f.sql<Array<{ state: string }>>(`select "state" from "organization_join_requests" where "id" = ?`, [request.id]);
    expect(row!.state).toBe('pending');
  });

  it('rejects with a reason, and refuses a reason over 500 characters', async () => {
    const c = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);

    const tooLong = await reject(c.administrator, request.id, { reason: 'x'.repeat(501), expectedVersion: request.version });
    expect(tooLong.statusCode).toBe(400);

    const res = await reject(c.administrator, request.id, { reason: 'Not one of ours', expectedVersion: request.version });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ state: 'rejected', decidedByKind: 'organization_administrator', placement: null });
  });

  it('decided lists only the last 90 days', async () => {
    const c = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);
    await reject(c.administrator, request.id, { expectedVersion: request.version });
    await f.sql(`update "organization_join_requests" set "decided_at" = now() - interval '91 days' where "id" = ?`, [request.id]);
    expect((await list(c.administrator, '?state=decided')).json().data).toEqual([]);
  });
});
