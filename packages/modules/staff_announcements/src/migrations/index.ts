/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array, listed in ascending timestamp. The platform reads
 * the array when the package is installed; a class that is in neither the array
 * nor the barrel is a migration that does not run.
 */

export const migrations = [];
