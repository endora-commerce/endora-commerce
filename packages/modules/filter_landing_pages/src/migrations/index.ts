/**
 * The `./migrations` subpath — every migration class `filter_landing_pages` owns, as one ordered
 * `migrations` array, beside the named export `db/migrations-registry.generated.ts` imports
 * (a migration class name is persisted in `mikro_orm_migrations`, so it is contract).
 */

import { Migration20261222T151149FilterLandingPagesInit } from './20261222T151149_filter_landing_pages_init.js';

export const migrations = [Migration20261222T151149FilterLandingPagesInit];

export { Migration20261222T151149FilterLandingPagesInit };
