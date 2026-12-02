import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, adminJoinRequestListResponseSchema, adminJoinRequestViewSchema } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN_COOKIES, TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { joinRequestFixtures } from './join-request-fixtures.js';

/**
 * `specs/191-membership-join-requests/` T069 (FR-070 – FR-074, FR-092;
 * `contracts/admin-api.md` §1 – §2) — the operator's queue:
 *
 * - the list filters by state, routing and Organization, oldest first by default;
 * - the detail is the full admin view;
 * - a read-only operator (`organizations:read-join-requests`) is `403` on approve, reject and placements;
 * - an operator decides a request routed to the operator, and one routed to the company (FR-073);
 * - without the read code the queue is `403`; an unknown id `404`.
 */
const READER = 'stub-join-request-reader';
const NOBODY = 'stub-join-request-nobody';

describe('the operator’s join-request queue (191 WP-6, T069)', () => {
  let h: BackendServerHandle;
  const f = joinRequestFixtures(() => h);
  const stamp = Date.now().toString().slice(-8);
  const as = (cookie: string) => ({ cookies: { b2b_session: cookie } });
  const ADMIN = 'stub-admin-session';
  const BASE = '/api/v1/admin/organization-join-requests';

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const user = async (label: string, permissions: string[]) => {
      const role = em.create(AdminRole, { code: `join_requests_${label}_${stamp}`, name: `join requests ${label}`, permissions });
      await em.persist(role).flush();
      const account = em.create(AdminUser, {
        email: `join-requests-${label}-${stamp}@example.test`,
        passwordHash: 'x'.repeat(60),
        firstName: 'Join',
        lastName: label,
        adminRoleId: role.id,
      });
      await em.persist(account).flush();
      return account.id;
    };
    ADMIN_COOKIES[READER] = { adminUserId: await user('reader', ['customers:read', 'organizations:read-join-requests']) };
    ADMIN_COOKIES[NOBODY] = { adminUserId: await user('nobody', ['customers:read']) };
  });

  afterAll(async () => {
    delete ADMIN_COOKIES[READER];
    delete ADMIN_COOKIES[NOBODY];
    await teardownBackendServer(h);
  });

  it('lists pending requests oldest first, filtered by routing and Organization', async () => {
    const c = await f.company();
    const first = await f.registrant();
    const second = await f.registrant();
    const a = await f.request(first.id, c.company.id, 'S191-ADMIN-NOTE');
    const b = await f.request(second.id, c.company.id);
    await f.sql(`update "organization_join_requests" set "routing" = 'operator', "operator_reason" = 'setting' where "id" = ?`, [b.id]);

    const res = await h.app.inject({ method: 'GET', url: `${BASE}?organizationId=${c.company.id}`, ...as(ADMIN) });
    expect(res.statusCode, res.body).toBe(200);
    const page = adminJoinRequestListResponseSchema.parse(res.json());
    expect(page.data.map((row) => row.id)).toEqual([a.id, b.id]);
    expect(page.meta.total).toBe(2);
    expect(page.data[0]).toMatchObject({
      organization: { id: c.company.id, name: c.company.name, status: 'active' },
      routing: 'organization_administrators',
      origin: 'port',
      note: 'S191-ADMIN-NOTE',
      registrant: { customerAccountId: first.id, email: first.email },
    });

    const routed = adminJoinRequestListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}?organizationId=${c.company.id}&routing=operator`, ...as(ADMIN) })).json(),
    );
    expect(routed.data.map((row) => row.id)).toEqual([b.id]);

    const newestFirst = adminJoinRequestListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}?organizationId=${c.company.id}&sort=-createdAt`, ...as(ADMIN) })).json(),
    );
    expect(newestFirst.data.map((row) => row.id)).toEqual([b.id, a.id]);

    const detail = await h.app.inject({ method: 'GET', url: `${BASE}/${a.id}`, ...as(READER) });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(adminJoinRequestViewSchema.parse(detail.json().data).id).toBe(a.id);
  });

  it('an operator decides a request routed to the operator and one routed to the company (FR-073)', async () => {
    const c = await f.company();
    const one = await f.registrant();
    const two = await f.registrant();
    const toOperator = await f.request(one.id, c.company.id);
    await f.sql(`update "organization_join_requests" set "routing" = 'operator', "operator_reason" = 'setting' where "id" = ?`, [toOperator.id]);
    const toCompany = await f.request(two.id, c.company.id);

    const approved = await h.app.inject({ method: 'POST', url: `${BASE}/${toOperator.id}/approve`, ...as(ADMIN), payload: { expectedVersion: toOperator.version } });
    expect(approved.statusCode, approved.body).toBe(200);
    expect(approved.json().data).toMatchObject({
      state: 'approved',
      decidedByKind: 'operator',
      placement: { isTarget: true, organization: { id: c.company.id } },
      grantedRole: { kind: 'member' },
    });
    const [entry] = await h.em().fork().find(AuditLogEntry, { objectType: 'organization_join_request', objectId: toOperator.id, action: 'organization.join_request.approve' });
    expect(entry!.actorAdminUserId).toBe(TEST_ADMIN_ID);

    const rejected = await h.app.inject({
      method: 'POST',
      url: `${BASE}/${toCompany.id}/reject`,
      ...as(ADMIN),
      payload: { reason: 'Not ours', expectedVersion: toCompany.version },
    });
    expect(rejected.statusCode, rejected.body).toBe(200);
    expect(rejected.json().data).toMatchObject({ state: 'rejected', decidedByKind: 'operator' });

    const decided = adminJoinRequestListResponseSchema.parse(
      (await h.app.inject({ method: 'GET', url: `${BASE}?organizationId=${c.company.id}&state=decided`, ...as(ADMIN) })).json(),
    );
    expect(decided.data.map((row) => row.id).sort()).toEqual([toOperator.id, toCompany.id].sort());
  });

  it('a read-only operator reads but is 403 on approve, reject and placements', async () => {
    const c = await f.company();
    const registrant = await f.registrant();
    const request = await f.request(registrant.id, c.company.id);
    expect((await h.app.inject({ method: 'GET', url: BASE, ...as(READER) })).statusCode).toBe(200);
    for (const res of [
      await h.app.inject({ method: 'POST', url: `${BASE}/${request.id}/approve`, ...as(READER), payload: { expectedVersion: 1 } }),
      await h.app.inject({ method: 'POST', url: `${BASE}/${request.id}/reject`, ...as(READER), payload: { expectedVersion: 1 } }),
      await h.app.inject({ method: 'GET', url: `${BASE}/${request.id}/placements`, ...as(READER) }),
    ]) {
      expect(res.statusCode, res.body).toBe(403);
    }
  });

  it('without the read code the queue is 403; an unknown or malformed id is 404', async () => {
    expect((await h.app.inject({ method: 'GET', url: BASE, ...as(NOBODY) })).statusCode).toBe(403);
    for (const id of ['00000000-0000-4000-8000-00000000ffff', 'not-a-uuid']) {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/${id}`, ...as(ADMIN) });
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json()).toMatchObject({ error: { code: ERROR_CODES.NOT_FOUND } });
    }
  });
});
