/**
 * The `./migrations` subpath — every migration class `url_redirects` owns, as one ordered
 * `migrations` array, beside the named export `db/migrations-registry.generated.ts` imports
 * (a migration class name is persisted in `mikro_orm_migrations`, so it is contract).
 */

import { Migration20261217T160245UrlRedirectsInit } from './20261217T160245_url_redirects_init.js';
import { Migration20261220T080011UrlRedirectsOperations } from './20261220T080011_url_redirects_operations.js';
import { Migration20261226T164650UrlRedirectsCompileFailure } from './20261226T164650_url_redirects_compile_failure.js';

export const migrations = [
  Migration20261217T160245UrlRedirectsInit,
  Migration20261220T080011UrlRedirectsOperations,
  Migration20261226T164650UrlRedirectsCompileFailure,
];

export {
  Migration20261217T160245UrlRedirectsInit,
  Migration20261220T080011UrlRedirectsOperations,
  Migration20261226T164650UrlRedirectsCompileFailure,
};
