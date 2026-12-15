import { defineModuleManifest } from '@endora-commerce/contracts';

/**
 * Staff announcements (`specs/212-staff-announcements/`) — announcements written
 * in the admin panel to all staff or to roles, delivered to the admin bell, with
 * an optional read confirmation and a read report.
 *
 * Operator-toggleable (Constitution XVII) and **shipped switched off** (FR-022):
 * `staff_announcements.enabled` defaults to `false` on fresh and upgraded
 * instances alike. While it is off the module behaves as never installed; its
 * rows and its bell entries stay in the database and reappear when it is
 * switched back on.
 *
 * Every port the module resolves belongs to a module listed in `dependencies`
 * (`check:port-dependencies`): `adminNotificationRecordPort`
 * (`admin_notifications`), `adminRolePort` (`admin_roles`), `adminUserReadPort`
 * (`admin_users`), `requireAdmin` / `requireAdminAny` (`auth`) and
 * `settingsReadPort` (`settings`).
 */
export const manifest = defineModuleManifest({
  id: 'staff_announcements',
  name: 'Staff announcements',
  description:
    'Announcements written in the admin panel to all staff or to roles, delivered to the bell, with read confirmation and a read report.',
  version: '1.0.0',
  dependencies: ['admin_notifications', 'admin_roles', 'admin_users', 'auth', 'settings'],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  settings: {
    moduleCode: 'staff_announcements',
    groups: [{ code: 'staff_announcements', name: 'Staff announcements' }],
    settings: [
      {
        // The operator's activation control. Platform-wide. Off by default (FR-022).
        code: 'staff_announcements.enabled',
        name: 'Staff announcements enabled',
        description:
          'Switches staff announcements on or off: the announcement screens, My announcements and the announcement entries in the bell. Nothing is deleted while it is off — announcements, read confirmations and bell entries reappear when it is switched back on.',
        groupCode: 'staff_announcements',
        valueType: 'boolean',
        defaultValue: false,
      },
      {
        // FR-012 — pre-fills the switch of a new announcement.
        code: 'staff_announcements.acknowledgement_required_default',
        name: 'Require acknowledgement by default',
        description:
          'Whether a new announcement starts with "Require acknowledgement" switched on. The author can still change it before publishing; announcements already written keep their own choice.',
        groupCode: 'staff_announcements',
        valueType: 'boolean',
        defaultValue: false,
      },
    ],
  },
  activation: { settingCode: 'staff_announcements.enabled', default: false },
  // One code for the whole management side and the read report (research
  // R-13): reading or acknowledging one's own announcements needs none (FR-005).
  permissions: [
    {
      code: 'staff_announcements:manage',
      module: 'staff_announcements',
      label: 'Manage staff announcements and view their read reports',
    },
  ],
  // `STAFF_ANNOUNCEMENT_ERROR_CODES` of the contracts package, spelled as literals
  // because the estate's checks read manifests as source (contracts/admin-api.md).
  errorCodes: [
    { code: 'STAFF_ANNOUNCEMENT_INCOMPLETE' },
    { code: 'STAFF_ANNOUNCEMENT_NOT_DRAFT' },
    { code: 'STAFF_ANNOUNCEMENT_NOT_PUBLISHED' },
    { code: 'STAFF_ANNOUNCEMENT_VERSION_CONFLICT' },
    { code: 'STAFF_ANNOUNCEMENT_WITHDRAWN' },
    { code: 'STAFF_ANNOUNCEMENT_ACKNOWLEDGEMENT_NOT_REQUIRED' },
  ],
  // Declared, with no way to start it in v1 (FR-010): no `cliCommands` export.
  erasureActions: ['staff_announcement.recipient.erase_for_admin_user'],
  // Principle XVI — the command palette (contracts/admin-ui.md §2). The keys are
  // relative to the module namespace; Polish search words live in the bundles
  // under `keywordsKey`. *My announcements* needs no code: every signed-in
  // administrator may read what was addressed to them (FR-005).
  actions: [
    {
      id: 'open-staff-announcements',
      labelKey: 'actions.openStaffAnnouncements.label',
      descriptionKey: 'actions.openStaffAnnouncements.description',
      icon: 'Megaphone',
      targetRoute: '/staff-announcements',
      requiredPermission: 'staff_announcements:manage',
      keywords: ['announcement', 'announcements', 'notice', 'broadcast', 'staff', 'read receipt', 'acknowledge'],
      keywordsKey: 'actions.openStaffAnnouncements.keywords',
      weight: 620,
    },
    {
      id: 'new-staff-announcement',
      labelKey: 'actions.newStaffAnnouncement.label',
      descriptionKey: 'actions.newStaffAnnouncement.description',
      icon: 'Megaphone',
      targetRoute: '/staff-announcements/new',
      requiredPermission: 'staff_announcements:manage',
      keywords: ['announcement', 'notice', 'broadcast', 'staff'],
      keywordsKey: 'actions.newStaffAnnouncement.keywords',
      weight: 621,
    },
    {
      id: 'open-my-announcements',
      labelKey: 'actions.openMyAnnouncements.label',
      descriptionKey: 'actions.openMyAnnouncements.description',
      icon: 'Inbox',
      targetRoute: '/my-announcements',
      keywords: ['announcement', 'announcements', 'notice', 'acknowledge'],
      keywordsKey: 'actions.openMyAnnouncements.keywords',
      weight: 622,
    },
  ],
});
