/**
 * The `./migrations` subpath — every migration class `url_redirects` owns, as one ordered
 * `migrations` array, beside the named export `db/migrations-registry.generated.ts` imports
 * (a migration class name is persisted in `mikro_orm_migrations`, so it is contract).
 */

import { Migration20261217T160245UrlRedirectsInit } from './20261217T160245_url_redirects_init.js';

export const migrations = [Migration20261217T160245UrlRedirectsInit];

export { Migration20261217T160245UrlRedirectsInit };
