/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array.
 *
 * The array is what the platform reads when this module is **installed**:
 * `src/packages/package-runtime.ts` takes `exported['migrations']` and refuses
 * the package outright when it is absent (D-168).
 *
 * Listed in ascending timestamp, which is the order of this module's own
 * migrations and of nothing else (feature 081): a manifest `dependencies` array
 * is the only thing ordering this block against another module's.
 *
 * The **named** exports stay beside the array, and the asymmetry with
 * `./backend` — which publishes an array and no named class (D-168) — is
 * deliberate. `db/migrations-registry.generated.ts` imports each class by name
 * from this specifier, and a migration class name is contract in a way an entity
 * class name is not: `mikro_orm_migrations` persists it, so it is a string every
 * already-migrated database holds.
 *
 * A class that is in neither the array nor the barrel is a migration that does
 * not run: `migration:pending` reports nothing pending and the first symptom is
 * a query against a table nobody created.
 */

import { Migration20260611T140350AdminNotificationsInit } from './20260611T140350_admin_notifications_init.js';
import { Migration20261007T194748AdminNotificationsMessageKeys } from './20261007T194748_admin_notifications_message_keys.js';
import { Migration20261214T142419AdminNotificationsSourceModule } from './20261214T142419_admin_notifications_source_module.js';
import { Migration20261228T190300AdminNotificationsRequiredPermission } from './20261228T190300_admin_notifications_required_permission.js';

export const migrations = [
  Migration20260611T140350AdminNotificationsInit,
  Migration20261007T194748AdminNotificationsMessageKeys,
  Migration20261214T142419AdminNotificationsSourceModule,
  Migration20261228T190300AdminNotificationsRequiredPermission,
];

export {
  Migration20260611T140350AdminNotificationsInit,
  Migration20261007T194748AdminNotificationsMessageKeys,
  Migration20261214T142419AdminNotificationsSourceModule,
  Migration20261228T190300AdminNotificationsRequiredPermission,
};
