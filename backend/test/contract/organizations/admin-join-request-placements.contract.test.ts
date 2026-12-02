import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { joinRequestPlacementListSchema } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { AdminRole, AdminUser, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { joinRequestFixtures, type JoinRequestCompany } from './join-request-fixtures.js';

/**
 * `specs/191-membership-join-requests/` T069a (FR-100 – FR-102, FR-106;
 * `contracts/admin-api.md` §2, §4) — where an operator may place the person:
 *
 * - a platform-wide operator gets the target and every active branch;
 * - a sales representative who reaches the target but not branch C (assigned
 *   to another representative) does not get C, and naming it is `404`;
 * - the detail names the placement only within the operator's reach;
 * - a request whose target is out of reach is `404` on read and approve.
 */
const REP = 'stub-join-request-rep';
const GRANTS = ['customers:read', 'organizations:read-join-requests', 'organizations:decide-join-requests'];

describe('placements of an operator’s approval (191 WP-6, T069a)', () => {
  let h: BackendServerHandle;
  const f = joinRequestFixtures(() => h);
  const stamp = Date.now().toString().slice(-8);
  const ADMIN = 'stub-admin-session';
  const BASE = '/api/v1/admin/organization-join-requests';
  const as = (cookie: string) => ({ cookies: { b2b_session: cookie } });
  let c: JoinRequestCompany;
  let foreign: JoinRequestCompany;
  let rolePermissionsBefore: string[] | null = null;
  const adminIds: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    c = await f.company('Reach');
    foreign = await f.company('Foreign');
    await withSystemScope('191: a sales representative of one company, another of its branch', async () => {
      const fork = h.orm.em.fork();
      let role = await fork.findOne(AdminRole, { code: 'sales_representative' });
      if (!role) {
        role = fork.create(AdminRole, { code: 'sales_representative', name: 'Sales Representative', permissions: GRANTS });
      } else {
        rolePermissionsBefore = [...role.permissions];
        role.permissions = Array.from(new Set([...role.permissions, ...GRANTS]));
      }
      await fork.persist(role).flush();
      const admin = (label: string): AdminUser =>
        fork.create(AdminUser, {
          email: `jr-rep-${label}-${stamp}@scope.local`,
          passwordHash: 'x'.repeat(60),
          adminRoleId: role!.id,
          firstName: 'Rep',
          lastName: label,
        });
      const rep = admin('rep');
      const other = admin('other');
      await fork.persist([rep, other]).flush();
      await fork
        .persist([
          fork.create(OrganizationSalesRepAssignment, { organizationId: c.company.id, adminUserId: rep.id }),
          fork.create(OrganizationSalesRepAssignment, { organizationId: c.branch.id, adminUserId: other.id }),
          fork.create(OrganizationSalesRepAssignment, { organizationId: foreign.company.id, adminUserId: other.id }),
        ])
        .flush();
      adminIds.push(rep.id, other.id);
      ADMIN_COOKIES[REP] = { adminUserId: rep.id };
    });
  });

  afterAll(async () => {
    delete ADMIN_COOKIES[REP];
    await withSystemScope('191: remove the representatives', async () => {
      const conn = h.em().getConnection();
      for (const id of adminIds) await conn.execute(`delete from "organization_sales_rep_assignments" where "admin_user_id" = ?`, [id]);
      if (rolePermissionsBefore) {
        const fork = h.orm.em.fork();
        const role = await fork.findOneOrFail(AdminRole, { code: 'sales_representative' });
        role.permissions = rolePermissionsBefore;
        await fork.flush();
      }
    });
    await teardownBackendServer(h);
  });

  it('a platform-wide operator gets the target and every active branch', async () => {
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/${request.id}/placements`, ...as(ADMIN) });
    expect(res.statusCode, res.body).toBe(200);
    const ids = joinRequestPlacementListSchema.parse(res.json().data).items.map((item) => item.organizationId);
    expect(ids).toEqual([c.company.id, c.branch.id]);
  });

  it('a representative reaching the target but not branch C neither gets C nor may name it', async () => {
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);
    const res = await h.app.inject({ method: 'GET', url: `${BASE}/${request.id}/placements`, ...as(REP) });
    expect(res.statusCode, res.body).toBe(200);
    const ids = joinRequestPlacementListSchema.parse(res.json().data).items.map((item) => item.organizationId);
    expect(ids).toEqual([c.company.id]);

    const refused = await h.app.inject({
      method: 'POST',
      url: `${BASE}/${request.id}/approve`,
      ...as(REP),
      payload: { placementOrganizationId: c.branch.id, expectedVersion: request.version },
    });
    expect(refused.statusCode, refused.body).toBe(404);
  });

  it('the detail names a branch placement only within the operator’s reach', async () => {
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);
    const approved = await h.app.inject({
      method: 'POST',
      url: `${BASE}/${request.id}/approve`,
      ...as(ADMIN),
      payload: { placementOrganizationId: c.branch.id, expectedVersion: request.version },
    });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json().data.placement).toEqual({ isTarget: false, organization: { id: c.branch.id, name: c.branch.name } });

    const seen = await h.app.inject({ method: 'GET', url: `${BASE}/${request.id}`, ...as(REP) });
    expect(seen.statusCode, seen.body).toBe(200);
    expect(seen.json().data).toMatchObject({ placement: { isTarget: false, organization: null }, grantedRole: null });
  });

  it('a request whose target is out of reach is 404 on read, placements and approve', async () => {
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, foreign.company.id);
    for (const res of [
      await h.app.inject({ method: 'GET', url: `${BASE}/${request.id}`, ...as(REP) }),
      await h.app.inject({ method: 'GET', url: `${BASE}/${request.id}/placements`, ...as(REP) }),
      await h.app.inject({ method: 'POST', url: `${BASE}/${request.id}/approve`, ...as(REP), payload: { expectedVersion: request.version } }),
    ]) {
      expect(res.statusCode, res.body).toBe(404);
    }
    const list = await h.app.inject({ method: 'GET', url: `${BASE}?organizationId=${foreign.company.id}`, ...as(REP) });
    expect(list.json().data).toEqual([]);
  });
});
