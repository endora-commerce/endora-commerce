/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array, listed in ascending timestamp. The platform reads
 * the array when the package is installed; a class that is in neither the array
 * nor the barrel is a migration that does not run.
 *
 * The named exports stay beside the array: `db/migrations-registry.generated.ts`
 * imports each class by name, and `mikro_orm_migrations` persists that name.
 */

import { Migration20261214T144650StaffAnnouncementsInit } from './20261214T144650_staff_announcements_init.js';

export const migrations = [Migration20261214T144650StaffAnnouncementsInit];

export { Migration20261214T144650StaffAnnouncementsInit };
