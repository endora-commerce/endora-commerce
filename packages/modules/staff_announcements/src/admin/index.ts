/**
 * `staff_announcements`' admin surface
 * (`specs/212-staff-announcements/contracts/admin-ui.md` §1): the management
 * list, the editor of a new announcement, one announcement (the editor while it
 * is a draft, the read-only detail once published or withdrawn), its read
 * report, and the recipient's side — *My announcements* and one announcement as
 * its recipient reads it, which is where the bell's entry leads (research R-19).
 *
 * The palette actions are the manifest's (`src/manifest.ts`, §2). While the
 * module is off the shell renders none of these (Principle XVII).
 *
 * **This entry exports data and nothing else**; every component is a
 * dynamic-import factory, so none of the screens is in the admin's entry chunk.
 */
import type { AdminContributions } from '@endora-commerce/admin-kit/contributions';
import { MANAGE_PERMISSION } from './lib/permissions.js';

const MANAGE_PATH = '/staff-announcements';

export const contributions: AdminContributions = {
  routes: [
    {
      path: MANAGE_PATH,
      component: () => import('./pages/StaffAnnouncementsPage.js'),
      requiredPermission: MANAGE_PERMISSION,
      index: true,
    },
    {
      // Static segments before `/:id`.
      path: `${MANAGE_PATH}/new`,
      component: () => import('./pages/StaffAnnouncementEditorPage.js'),
      requiredPermission: MANAGE_PERMISSION,
    },
  ],
  nav: [
    {
      to: MANAGE_PATH,
      labelKey: 'nav.manage.label',
      icon: 'Megaphone',
      // After transactional e-mails' three rows (200–400).
      section: 'messaging',
      weight: 500,
      requiredPermission: MANAGE_PERMISSION,
    },
  ],
};
