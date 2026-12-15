import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StaffAnnouncementDetail } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  ADMIN,
  makeAdmin,
  makeRole,
  switchOnStaffAnnouncements,
} from '../../integration/staff_announcements/fixtures.js';

/**
 * Every management route of `staff_announcements` is gated on
 * `staff_announcements:manage` (`contracts/admin-api.md` §1; US1 AS-5): 403
 * without it, 401 signed out. Requests carry a valid body, so the guard — not
 * the schema — is what answers.
 */

const API = '/api/v1/admin/staff-announcements';

describe('staff_announcements — management permissions', () => {
  let h: BackendServerHandle;
  let draft: StaffAnnouncementDetail;
  let withoutManage: Record<string, string>;
  let withManage: Record<string, string>;

  const routes = (): Array<{ method: 'GET' | 'POST' | 'PATCH'; url: string; payload?: Record<string, unknown> }> => [
    { method: 'GET', url: `${API}/form-defaults` },
    { method: 'GET', url: `${API}/audience-options` },
    { method: 'POST', url: API, payload: { title: 'Nope' } },
    { method: 'GET', url: `${API}/${draft.id}` },
    { method: 'PATCH', url: `${API}/${draft.id}`, payload: { expectedVersion: draft.version, title: 'Nope' } },
    { method: 'POST', url: `${API}/${draft.id}/publish`, payload: { expectedVersion: draft.version } },
  ];

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
    const created = await h.app.inject({ method: 'POST', url: API, cookies: ADMIN, payload: { title: 'Draft' } });
    expect(created.statusCode, created.body).toBe(201);
    draft = created.json() as StaffAnnouncementDetail;

    const readOnly = await makeRole(h, ['admin:read', 'orders:read']);
    withoutManage = (await makeAdmin(h, { roleId: readOnly.id })).cookies;
    const managers = await makeRole(h, ['staff_announcements:manage']);
    withManage = (await makeAdmin(h, { roleId: managers.id })).cookies;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('answers 403 FORBIDDEN to an administrator without staff_announcements:manage', async () => {
    for (const route of routes()) {
      const res = await h.app.inject({ ...route, cookies: withoutManage });
      expect(res.statusCode, `${route.method} ${route.url}: ${res.body}`).toBe(403);
    }
    const after = await h.app.inject({ method: 'GET', url: `${API}/${draft.id}`, cookies: ADMIN });
    expect((after.json() as StaffAnnouncementDetail).title).toBe('Draft');
  });

  it('answers 401 to a signed-out request', async () => {
    for (const route of routes()) {
      const res = await h.app.inject({ ...route });
      expect(res.statusCode, `${route.method} ${route.url}: ${res.body}`).toBe(401);
    }
  });

  it('admits a role holding only staff_announcements:manage', async () => {
    const res = await h.app.inject({ method: 'GET', url: `${API}/audience-options`, cookies: withManage });
    expect(res.statusCode, res.body).toBe(200);
    const created = await h.app.inject({ method: 'POST', url: API, cookies: withManage, payload: {} });
    expect(created.statusCode, created.body).toBe(201);
  });
});
