import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { contributions as staffAnnouncementsAdmin } from '@endora-commerce/mod-staff-announcements/admin';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  actionRouteFindings,
  declaredActions,
  expectLabels,
  expectTargetsOwnRoutes,
  type ExpectedAction,
} from '../projects/palette-actions-shared.js';
import {
  makeAdmin,
  makeRole,
  switchOffStaffAnnouncements,
  switchOnStaffAnnouncements,
} from '../../integration/staff_announcements/fixtures.js';

/**
 * Staff announcements under ⌘K (`specs/212-staff-announcements/` FR-019, task
 * T079; Principle XVI, XVII). The module ships switched off, so by default no
 * action is served to anyone. Switched on, a manager gets all three and a role
 * without `staff_announcements:manage` gets *My announcements* only — reading
 * one's own announcements needs no permission (FR-005). Switched off again,
 * none is served.
 */
const EXPECTED: readonly ExpectedAction[] = [
  {
    id: 'open-staff-announcements',
    route: '/staff-announcements',
    permission: 'staff_announcements:manage',
    icon: 'Megaphone',
    label: { en: 'Staff announcements', pl: 'Ogłoszenia dla pracowników' },
  },
  {
    id: 'new-staff-announcement',
    route: '/staff-announcements/new',
    permission: 'staff_announcements:manage',
    icon: 'Megaphone',
    label: { en: 'New staff announcement', pl: 'Nowe ogłoszenie dla pracowników' },
  },
];

const MY_ANNOUNCEMENTS = 'open-my-announcements';
/** *My announcements* needs no permission (FR-005), so it is declared without `requiredPermission`. */
const MINE: ExpectedAction = {
  id: MY_ANNOUNCEMENTS,
  route: '/my-announcements',
  permission: '',
  icon: 'Inbox',
  label: { en: 'My announcements', pl: 'Moje ogłoszenia' },
};
const ALL_THREE = ['new-staff-announcement', MY_ANNOUNCEMENTS, 'open-staff-announcements'];

describe('staff_announcements palette actions (212 FR-019, T079)', () => {
  let h: BackendServerHandle;
  let manager: Record<string, string>;
  let staff: Record<string, string>;

  /** The ids of this module's actions served to the holder of `cookies`, sorted. */
  const served = async (cookies: Record<string, string>): Promise<string[]> => {
    const response = await h.app.inject({ method: 'GET', url: '/api/v1/admin/admin-actions?language=en', cookies });
    expect(response.statusCode, response.body).toBe(200);
    const body = response.json() as { data: { data: Array<{ actionId: string; moduleId: string }> } };
    return body.data.data
      .filter((action) => action.moduleId === 'staff_announcements')
      .map((action) => action.actionId)
      .sort();
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    const managers = await makeRole(h, ['staff_announcements:manage']);
    manager = (await makeAdmin(h, { roleId: managers.id })).cookies;
    const others = await makeRole(h, ['orders:read']);
    staff = (await makeAdmin(h, { roleId: others.id })).cookies;
  }, 60_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('declares the three actions; My announcements without a permission', () => {
    expect(
      declaredActions('staff_announcements').map((action) => [action.id, action.targetRoute, action.requiredPermission, action.icon]),
    ).toEqual([
      ...EXPECTED.map((action) => [action.id, action.route, action.permission, action.icon]),
      [MINE.id, MINE.route, undefined, MINE.icon],
    ]);
  });

  it('each opens a screen of the module’s own admin layer, on the action’s code', () => {
    expectTargetsOwnRoutes('staff_announcements', staffAnnouncementsAdmin);
  });

  it('each resolves to a real API route with that route’s permission (check:action-route-permissions)', () => {
    const result = actionRouteFindings('staff_announcements');
    expect(result.violations).toEqual([]);
    expect(result.stale).toEqual([]);
    expect(result.ledgered).toEqual([]);
  });

  it('serves none to anyone while the module is off — its shipped state', async () => {
    // The shared harness boots every module activated, so the shipped default (off,
    // `manifest.test.ts`) is put in place the way an operator's fresh install has it.
    await switchOffStaffAnnouncements(h);
    expect(await served(manager)).toEqual([]);
    expect(await served(staff)).toEqual([]);
  });

  it('switched on: all three to a manager, only My announcements to a role without manage, labelled in English and Polish', async () => {
    await switchOnStaffAnnouncements(h);
    expect(await served(manager)).toEqual(ALL_THREE);
    expect(await served(staff)).toEqual([MY_ANNOUNCEMENTS]);
    await expectLabels(h, 'staff_announcements', [...EXPECTED, MINE]);
  });

  it('serves none again once switched off', async () => {
    await switchOffStaffAnnouncements(h);
    expect(await served(manager)).toEqual([]);
    expect(await served(staff)).toEqual([]);
  });
});
