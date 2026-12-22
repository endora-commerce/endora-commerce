import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  staffAnnouncementFormDefaultsSchema,
  type StaffAnnouncementDetail,
} from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ADMIN, makeRole, publish, setSetting, switchOnStaffAnnouncements } from './fixtures.js';

/**
 * US4 — the acknowledgement default (`specs/212-staff-announcements/spec.md`
 * US4 AS-1…AS-3, FR-012; tasks.md T044). A new announcement's switch is
 * pre-filled from `staff_announcements.acknowledgement_required_default`
 * (factory off); the author may change it while the announcement is a draft,
 * and it is locked once published.
 */

const API = '/api/v1/admin/staff-announcements';
const CODE = 'staff_announcements.acknowledgement_required_default';

describe('staff_announcements — acknowledgement default (US4)', () => {
  let h: BackendServerHandle;

  const formDefaults = async () => {
    const res = await h.app.inject({ method: 'GET', url: `${API}/form-defaults`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return staffAnnouncementFormDefaultsSchema.parse(res.json());
  };
  const create = async (payload: Record<string, unknown>): Promise<StaffAnnouncementDetail> => {
    const res = await h.app.inject({ method: 'POST', url: API, cookies: ADMIN, payload });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as StaffAnnouncementDetail;
  };
  const get = async (id: string): Promise<StaffAnnouncementDetail> =>
    (await h.app.inject({ method: 'GET', url: `${API}/${id}`, cookies: ADMIN })).json() as StaffAnnouncementDetail;

  beforeAll(async () => {
    h = await setupBackendServer();
    await switchOnStaffAnnouncements(h);
  });

  afterAll(async () => {
    await setSetting(h, CODE, false);
    await teardownBackendServer(h);
  });

  it('the setting is declared off by factory default and listed under the staff_announcements group', async () => {
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/admin/settings/${CODE}`, cookies: ADMIN });
    expect(detail.statusCode, detail.body).toBe(200);
    expect(detail.json()).toMatchObject({ code: CODE, defaultValue: false });

    const list = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/settings?groupCode=staff_announcements',
      cookies: ADMIN,
    });
    expect(list.statusCode, list.body).toBe(200);
    const codes = (list.json() as { groups: Array<{ settings: Array<{ code: string }> }> }).groups
      .flatMap((g) => g.settings)
      .map((s) => s.code);
    expect(codes).toContain(CODE);
  });

  it('AS-1: GET /form-defaults answers the setting as it is now', async () => {
    await setSetting(h, CODE, false);
    expect(await formDefaults()).toEqual({ requiresAcknowledgement: false });
    await setSetting(h, CODE, true);
    expect(await formDefaults()).toEqual({ requiresAcknowledgement: true });
  });

  it('AS-2: a create without the field takes the setting; an explicit value wins', async () => {
    await setSetting(h, CODE, true);
    expect((await create({ title: 'Default on' })).requiresAcknowledgement).toBe(true);
    expect((await create({ title: 'Explicit off', requiresAcknowledgement: false })).requiresAcknowledgement).toBe(false);
    await setSetting(h, CODE, false);
    expect((await create({ title: 'Default off' })).requiresAcknowledgement).toBe(false);
  });

  it('AS-3: changing the setting leaves the existing drafts as they were', async () => {
    await setSetting(h, CODE, true);
    const draft = await create({ title: 'Written while on' });
    await setSetting(h, CODE, false);
    expect((await get(draft.id)).requiresAcknowledgement).toBe(true);
  });

  it('the switch can be changed on a draft and is locked once published (409 STAFF_ANNOUNCEMENT_NOT_DRAFT)', async () => {
    const draft = await create({ title: 'Toggle', requiresAcknowledgement: false });
    const toggled = await h.app.inject({
      method: 'PATCH',
      url: `${API}/${draft.id}`,
      cookies: ADMIN,
      payload: { expectedVersion: draft.version, requiresAcknowledgement: true },
    });
    expect(toggled.statusCode, toggled.body).toBe(200);
    expect((toggled.json() as StaffAnnouncementDetail).requiresAcknowledgement).toBe(true);

    const role = await makeRole(h, []);
    const published = await publish(h, { audience: [{ kind: 'role', refId: role.id }], requiresAcknowledgement: false });
    const refused = await h.app.inject({
      method: 'PATCH',
      url: `${API}/${published.id}`,
      cookies: ADMIN,
      payload: { expectedVersion: published.version, requiresAcknowledgement: true },
    });
    expect(refused.statusCode, refused.body).toBe(409);
    expect((refused.json() as { error: { code: string } }).error.code).toBe('STAFF_ANNOUNCEMENT_NOT_DRAFT');
    expect((await get(published.id)).requiresAcknowledgement).toBe(false);
  });
});
