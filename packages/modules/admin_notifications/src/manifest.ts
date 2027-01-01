import { defineModuleManifest } from '@endora-commerce/contracts';

/**
 * Admin notifications — minimal "bell" surface.
 *
 * Introduced by feature 026 (Organizations) to deliver in-app
 * notifications to admins when a new Organization registers. The
 * module is intentionally generic so future features (low-stock
 * alerts, RFQ awaiting reply, etc.) can write into the same feed.
 *
 * The schema is owned by migration 048_admin_notifications_init.ts.
 */
export const manifest = defineModuleManifest({
  id: 'admin_notifications',
  name: 'Admin notifications',
  description:
    'In-app notification feed surfaced in the admin top-nav bell. Generic so any module can write entries.',
  version: '1.0.0',
  // `auth` added with the conversion: the admin routes are gated by
  // `requireAdmin`, which `auth` owns. `admin_roles` since issue #518: the
  // bell asks its `permissionService` whether the reader holds `admin:read`,
  // which admits the `all_admins` broadcasts (one that names a permission
  // of its own is admitted by that, issue #2909). It depends on nothing, so the
  // edge closes no cycle.
  // `customer_accounts` since issue #3915: before `adminNotificationErasurePort` rewords an entry it
  // checks that the account is anonymised.
  dependencies: ['admin_roles', 'admin_users', 'auth', 'customer_accounts'],
  // Issue #884 — the bundle carries the settings group's translated heading.
  i18n: { bundlesDir: 'i18n' },
  settings: {
    moduleCode: 'admin_notifications',
    groups: [{ code: 'admin_notifications', name: 'Admin notifications' }],
    settings: [
      {
        // Feature 073 — the operator's activation control. Platform-wide.
        code: 'admin_notifications.enabled',
        name: 'Admin notifications enabled',
        description:
          'Switches the admin notification centre on or off. Nothing is deleted while it is off.',
        groupCode: 'admin_notifications',
        valueType: 'boolean',
        defaultValue: true,
      },
    ],
  },
  // Issue #3915 — what an erasure pass of another module may ask, also while this one is off.
  erasurePorts: { grants: ['adminNotificationErasurePort'] },
  activation: { settingCode: 'admin_notifications.enabled', default: true },
  // Feature 026 checklist — `routes.admin.ts` has gated the bell on this code
  // since 026 while no manifest declared it, so only a role holding `'*'` could
  // open the notification feed. The code keeps its historical spelling for the
  // same reason `audit_log:read` and `integrations:manage` keep theirs: it is
  // the string the route checks, and `module` is what puts the row under the
  // right heading on the role matrix.
  //
  // Issue #518 narrowed what it grants: the bell answers every signed-in admin
  // their own notifications with no code, and `admin:read` admits only the
  // `all_admins` broadcasts — hence the label.
  permissions: [
    {
      code: 'admin:read',
      module: 'admin_notifications',
      label: 'View notifications sent to all admins',
    },
  ],
  // `specs/192-organization-merge/` (issue #2136) — a notification about a
  // merged-away Organization or Project is history: it stays on the archived
  // loser, which leads to the survivor (FR-051, FR-063), and the link it opens is
  // its producer's `linkPath`, not this module's to rewrite. A participation of
  // `kept` alone writes nothing: no phase, no step, no participant.
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'notification-subjects',
        references: [
          {
            entity: 'AdminNotification',
            property: 'subjectId',
            polymorphic: { discriminator: 'subjectType', value: 'organization' },
            disposition: 'kept',
          },
        ],
      },
      {
        host: 'project',
        key: 'notification-subjects',
        references: [
          {
            entity: 'AdminNotification',
            property: 'subjectId',
            polymorphic: { discriminator: 'subjectType', value: 'project' },
            disposition: 'kept',
          },
        ],
      },
    ],
  },
});
