import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, joinRequestPlacementListSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedAdHocOrganization } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { joinRequestFixtures } from './join-request-fixtures.js';

/**
 * `specs/191-membership-join-requests/` T057a (FR-100 – FR-106;
 * `contracts/storefront-api.md` §3, §5) — where a company administrator may
 * place the person:
 *
 * - without roll-up the placements are the company alone, and naming a branch
 *   is `404`;
 * - with roll-up the live, active branches are listed and accepted, and the
 *   person's next authenticated request is scoped to the branch with the role;
 * - a blocked branch is not listed and naming it is `409 placement_not_active`;
 * - the target's parent and another tree's Organization are `404`;
 * - a decided row names the placement only within the viewer's reach;
 * - a roll-up administrator of the root neither lists nor decides a request
 *   addressed to a branch.
 */
describe('placements of a company administrator’s approval (191 WP-5, T057a)', () => {
  let h: BackendServerHandle;
  const f = joinRequestFixtures(() => h);
  const as = (cookie: string) => ({ cookies: { b2b_session: cookie } });
  const placements = (cookie: string, id: string, query = '') =>
    h.app.inject({ method: 'GET', url: `/api/v1/organizations/mine/join-requests/${id}/placements${query}`, ...as(cookie) });
  const approve = (cookie: string, id: string, payload: object) =>
    h.app.inject({ method: 'POST', url: `/api/v1/organizations/mine/join-requests/${id}/approve`, ...as(cookie), payload });
  const list = (cookie: string, query = '') =>
    h.app.inject({ method: 'GET', url: `/api/v1/organizations/mine/join-requests${query}`, ...as(cookie) });

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('without roll-up: the company alone, and a named branch is 404', async () => {
    const c = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);

    const res = await placements(c.administrator, request.id);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const parsed = joinRequestPlacementListSchema.parse(res.json().data);
    expect(parsed.items.map((item) => item.organizationId)).toEqual([c.company.id]);
    expect(parsed.items[0]).toMatchObject({ isTarget: true, depth: 0 });
    expect(parsed.items[0]!.defaultOrganizationRoleId).toBe(await predefinedRoleIdOf(h.em().fork(), c.company.id, 'member'));

    const refused = await approve(c.administrator, request.id, { placementOrganizationId: c.branch.id, expectedVersion: request.version });
    expect(refused.statusCode, refused.body).toBe(404);
  });

  it('with roll-up: branches listed and accepted; the next request is scoped to the branch with the role', async () => {
    const c = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);

    const parsed = joinRequestPlacementListSchema.parse((await placements(c.rollupAdministrator, request.id)).json().data);
    expect(parsed.items.map((item) => item.organizationId)).toEqual([c.company.id, c.branch.id]);
    expect(parsed.items[1]).toMatchObject({ isTarget: false, depth: 1, parentOrganizationId: c.company.id });

    const branchMember = await predefinedRoleIdOf(h.em().fork(), c.branch.id, 'member');
    const res = await approve(c.rollupAdministrator, request.id, {
      placementOrganizationId: c.branch.id,
      organizationRoleId: branchMember,
      expectedVersion: request.version,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({
      state: 'approved',
      placement: { isTarget: false, organization: { id: c.branch.id, name: c.branch.name } },
      grantedRole: { id: branchMember, kind: 'member' },
    });

    // The session is kept; the next authenticated request resolves the branch (FR-008).
    const me = await h.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      cookies: { b2b_session: (await loginCookie(registrant.email)) },
    });
    expect(me.statusCode, me.body).toBe(200);
    expect(me.json().data.organization.id).toBe(c.branch.id);
    expect(me.json().data.customerAccount.organizationRole).toMatchObject({ id: branchMember });

    // The administrator without roll-up sees the decision but not the branch.
    const decided = (await list(c.administrator, '?state=decided')).json().data as Array<{ id: string; placement: unknown; grantedRole: unknown }>;
    expect(decided.find((row) => row.id === request.id)).toMatchObject({ placement: { isTarget: false, organization: null }, grantedRole: null });
  });

  it('a blocked branch is not listed, and naming it is 409 placement_not_active', async () => {
    const c = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);

    const ids = joinRequestPlacementListSchema
      .parse((await placements(c.rollupAdministrator, request.id)).json().data)
      .items.map((item) => item.organizationId);
    expect(ids).not.toContain(c.blockedBranch.id);

    const res = await approve(c.rollupAdministrator, request.id, { placementOrganizationId: c.blockedBranch.id, expectedVersion: request.version });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({
      error: { code: ERROR_CODES.ORGANIZATION_JOIN_REQUEST_NOT_APPROVABLE, details: [{ issue: 'placement_not_active' }] },
    });
  });

  it('the target’s parent and another tree’s Organization are 404; a role of the company used with a branch is 404', async () => {
    const root = await seedAdHocOrganization(h.em().fork(), `JR root ${Date.now()}`);
    const c = await f.company();
    await f.sql(`update "organizations" set "parent_id" = ?, "path" = ? || substr("path", 2) where "id" = ?`, [root.id, root.path, c.company.id]);
    const other = await f.company('Other');
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);

    for (const placementOrganizationId of [root.id, other.company.id, other.branch.id]) {
      const res = await approve(c.rollupAdministrator, request.id, { placementOrganizationId, expectedVersion: request.version });
      expect(res.statusCode, res.body).toBe(404);
    }
    const companyMember = await predefinedRoleIdOf(h.em().fork(), c.company.id, 'member');
    const res = await approve(c.rollupAdministrator, request.id, {
      placementOrganizationId: c.branch.id,
      organizationRoleId: companyMember,
      expectedVersion: request.version,
    });
    expect(res.statusCode, res.body).toBe(404);
  });

  it('a roll-up administrator of the root neither lists nor decides a request addressed to a branch', async () => {
    const c = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.branch.id);
    await f.sql(`update "organization_join_requests" set "routing" = 'organization_administrators' where "id" = ?`, [request.id]);

    expect((await list(c.rollupAdministrator)).json().data.map((row: { id: string }) => row.id)).not.toContain(request.id);
    expect((await placements(c.rollupAdministrator, request.id)).statusCode).toBe(404);
    expect((await approve(c.rollupAdministrator, request.id, { expectedVersion: request.version })).statusCode).toBe(404);
  });

  async function loginCookie(email: string): Promise<string> {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/login',
      payload: { email, password: 'a-very-strong-password-191' },
    });
    expect(res.statusCode, res.body).toBe(200);
    const cookie = res.cookies.find((c) => c.name === 'b2b_session');
    return cookie!.value;
  }
});
