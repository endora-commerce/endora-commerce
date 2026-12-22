import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  staffAnnouncementReportResponseSchema,
  type StaffAnnouncementDetail,
  type StaffAnnouncementReportResponse,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { ADMIN, makeAdmin, makeRole, publish, switchOnStaffAnnouncements } from './fixtures.js';

/**
 * US3 — the read report (`specs/212-staff-announcements/spec.md` US3
 * AS-1…AS-7, FR-013–FR-015b, A-10, SC-006; data-model §3; tasks.md T040).
 * One row per recipient; totals always cover every row and add up:
 * `done + outstanding + noLongerActive = recipients`.
 */

const API = '/api/v1/admin/staff-announcements';
const MINE = '/api/v1/admin/my-announcements';

describe('staff_announcements — the read report (US3)', () => {
  let h: BackendServerHandle;

  const report = async (
    id: string,
    filter?: 'all' | 'outstanding',
    cookies: Record<string, string> = ADMIN,
  ): Promise<StaffAnnouncementReportResponse> => {
    const res = await h.app.inject({
      method: 'GET',
      url: `${API}/${id}/report${filter ? `?filter=${filter}` : ''}`,
      cookies,
    });
    expect(res.statusCode, res.body).toBe(200);
    return staffAnnouncementReportResponseSchema.parse(res.json());
  };
  const open = (id: string, cookies: Record<string, string>) =>
    h.app.inject({ method: 'POST', url: `${MINE}/${id}/open`, cookies, payload: {} });
  const acknowledge = (id: string, cookies: Record<string, string>) =>
    h.app.inject({ method: 'POST', url: `${MINE}/${id}/acknowledge`, cookies, payload: {} });

  /** A role of three named people and an announcement to it. */
  const teamOfThree = async (requiresAcknowledgement: boolean) => {
    const role = await makeRole(h, [], `Team ${Math.random().toString(36).slice(2, 8)}`);
    const anna = await makeAdmin(h, { roleId: role.id, firstName: 'Anna', lastName: 'Nowak' });
    const bartek = await makeAdmin(h, { roleId: role.id, firstName: 'Bartek', lastName: 'Kowal' });
    const celina = await makeAdmin(h, { roleId: role.id, firstName: 'Celina', lastName: 'Lis' });
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }], requiresAcknowledgement });
    return { role, anna, bartek, celina, published };
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('AS-1/AS-2: the read date per person, the outstanding list and totals without acknowledgement', async () => {
    const { anna, bartek, celina, published, role } = await teamOfThree(false);
    expect((await open(published.id, anna.cookies)).statusCode).toBe(200);

    const all = await report(published.id);
    expect(all.announcement).toMatchObject({ id: published.id, status: 'published', requiresAcknowledgement: false });
    expect(all.totals).toEqual({ recipients: 3, read: 1, acknowledged: null, outstanding: 2, noLongerActive: 0 });
    const annaRow = all.rows.find((r) => r.person?.id === anna.adminUserId);
    expect(annaRow).toMatchObject({
      person: { id: anna.adminUserId, name: 'Anna Nowak' },
      roleAtPublication: { id: role.id, name: role.name },
      state: 'read',
      noLongerActive: false,
      acknowledgedAt: null,
    });
    expect(annaRow?.firstReadAt).not.toBeNull();
    // Outstanding first, then by name.
    expect(all.rows.map((r) => r.person?.id)).toEqual([bartek.adminUserId, celina.adminUserId, anna.adminUserId]);

    const outstanding = await report(published.id, 'outstanding');
    expect(outstanding.rows.map((r) => r.person?.id)).toEqual([bartek.adminUserId, celina.adminUserId]);
    expect(outstanding.rows.every((r) => r.state === 'not_read')).toBe(true);
    expect(outstanding.totals).toEqual(all.totals);
  });

  it('AS-3: three states with acknowledgement, and the totals that add up', async () => {
    const { anna, bartek, celina, published } = await teamOfThree(true);
    await open(published.id, bartek.cookies);
    await acknowledge(published.id, anna.cookies);

    const all = await report(published.id);
    const stateOf = (id: string) => all.rows.find((r) => r.person?.id === id)?.state;
    expect(stateOf(anna.adminUserId)).toBe('acknowledged');
    expect(stateOf(bartek.adminUserId)).toBe('read_not_acknowledged');
    expect(stateOf(celina.adminUserId)).toBe('not_read');
    expect(all.totals).toEqual({ recipients: 3, read: 2, acknowledged: 1, outstanding: 2, noLongerActive: 0 });

    const outstanding = await report(published.id, 'outstanding');
    expect(outstanding.rows.map((r) => r.person?.id).sort()).toEqual(
      [bartek.adminUserId, celina.adminUserId].sort(),
    );
  });

  it('AS-4/AS-5: deactivated before reading is no longer active; after reading still counts as read; a deleted account too', async () => {
    const { anna, bartek, celina, published } = await teamOfThree(false);
    await open(published.id, anna.cookies);
    await h.em().nativeUpdate(AdminUser, { id: anna.adminUserId }, { status: 'inactive' } as never);
    await h.em().nativeUpdate(AdminUser, { id: bartek.adminUserId }, { status: 'inactive' } as never);
    await h.em().nativeUpdate(AdminUser, { id: celina.adminUserId }, { deletedAt: new Date() } as never);

    const all = await report(published.id);
    expect(all.totals).toEqual({ recipients: 3, read: 1, acknowledged: null, outstanding: 0, noLongerActive: 2 });
    const rowOf = (id: string) => all.rows.find((r) => r.person?.id === id);
    expect(rowOf(anna.adminUserId)).toMatchObject({ state: 'read', noLongerActive: false });
    expect(rowOf(bartek.adminUserId)).toMatchObject({ state: 'not_read', noLongerActive: true });
    expect(rowOf(celina.adminUserId)).toMatchObject({
      state: 'not_read',
      noLongerActive: true,
      person: { id: celina.adminUserId, name: 'Celina Lis' },
    });
    expect((await report(published.id, 'outstanding')).rows).toEqual([]);
  });

  it('AS-6 / A-10 / SC-006: a recipient without report access is refused 403', async () => {
    const { anna, published } = await teamOfThree(false);
    const res = await h.app.inject({ method: 'GET', url: `${API}/${published.id}/report`, cookies: anna.cookies });
    expect(res.statusCode, res.body).toBe(403);
  });

  it('FR-015: an author who lost staff_announcements:manage is refused 403', async () => {
    const managers = await makeRole(h, ['staff_announcements:manage']);
    const author = await makeAdmin(h, { roleId: managers.id });
    const published = await publish(h, { audience: [{ kind: 'everyone' }] }, author.cookies);
    expect((await report(published.id, undefined, author.cookies)).totals.recipients).toBeGreaterThan(0);

    await h.em().nativeUpdate(AdminRole, { id: managers.id }, { permissions: [] } as never);
    const res = await h.app.inject({ method: 'GET', url: `${API}/${published.id}/report`, cookies: author.cookies });
    expect(res.statusCode, res.body).toBe(403);
  });

  it('a draft has no report: 404', async () => {
    const draft = (
      await h.app.inject({ method: 'POST', url: API, cookies: ADMIN, payload: { title: 'Draft' } })
    ).json() as StaffAnnouncementDetail;
    const res = await h.app.inject({ method: 'GET', url: `${API}/${draft.id}/report`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(404);
    expect((res.json() as { error: { code: string } }).error.code).toBe('NOT_FOUND');
  });

  it('AS-7: the role name at publication is shown after the role was renamed and deleted', async () => {
    const { anna, published, role } = await teamOfThree(false);
    await h.em().nativeUpdate(AdminRole, { id: role.id }, { name: 'Renamed team' } as never);
    expect((await report(published.id)).rows.find((r) => r.person?.id === anna.adminUserId)?.roleAtPublication).toEqual({
      id: role.id,
      name: role.name,
    });
    await h.em().nativeUpdate(AdminUser, { adminRoleId: role.id }, { adminRoleId: null } as never);
    await h.em().nativeDelete(AdminRole, { id: role.id });
    expect((await report(published.id)).rows.find((r) => r.person?.id === anna.adminUserId)?.roleAtPublication).toEqual({
      id: role.id,
      name: role.name,
    });
  });
});
