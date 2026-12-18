import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminNotificationRecordPort,
  AdminRolePort,
  AdminUserReadPort,
} from '@endora-commerce/contracts';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';

/**
 * The foreign ports this module calls (`contracts/module-manifest.md` §2), each
 * a `lazyPort` resolved per use — never captured — so a call answers on its
 * owner's effective state at that moment. Every owner is a binding dependency
 * of the manifest (`check:port-dependencies`).
 */
export interface StaffAnnouncementsPorts {
  /** `admin_notifications` — the bell entries, written on the Command's EntityManager. */
  readonly bell: AdminNotificationRecordPort<EntityManager>;
  /** `admin_users` — recipients, live names and account state. */
  readonly adminUsers: AdminUserReadPort;
  /** `admin_roles` — role existence and names. */
  readonly adminRoles: AdminRolePort;
  /** `settings` — `staff_announcements.acknowledgement_required_default`. */
  readonly settings: SettingsReadPort;
}
