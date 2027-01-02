/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array.
 *
 * The array is what the platform reads when this module is **installed**:
 * `src/packages/package-runtime.ts` takes `exported['migrations']` and refuses
 * the package outright when it is absent (D-168).
 *
 * Listed in ascending timestamp, which orders **this module's own** migrations
 * and nothing else (feature 081). Where the block sits relative to every other
 * module's is decided by the manifest `dependencies` graph.
 *
 * The **named** exports stay, and the asymmetry with `./backend` — which
 * publishes an array and no entity class by name (D-168) — is deliberate.
 * `db/migrations-registry.generated.ts` imports each class by name from this
 * specifier, and a migration class name is contract in a way an entity class
 * name is not: `mikro_orm_migrations` persists it, so it is a string every
 * already-migrated database holds.
 *
 * A class that is in neither the array nor the barrel is a migration that does
 * not run: `migration:pending` reports nothing pending and the first symptom
 * is a query against a table nobody created.
 */

import { Migration20260507T142354AdminActionsInit } from './20260507T142354_admin_actions_init.js';
import { Migration20261030T145645AdminActionsKeywordsKey } from './20261030T145645_admin_actions_keywords_key.js';
import { Migration20261209T120000AdminActionsWhenSetting } from './20261209T120000_admin_actions_when_setting.js';
import { Migration20261228T050319AdminActionsRequiredPermissions } from './20261228T050319_admin_actions_required_permissions.js';
import { Migration20270101T143157AdminActionsAudience } from './20270101T143157_admin_actions_audience.js';

export const migrations = [
  Migration20260507T142354AdminActionsInit,
  Migration20261030T145645AdminActionsKeywordsKey,
  Migration20261209T120000AdminActionsWhenSetting,
  Migration20261228T050319AdminActionsRequiredPermissions,
  Migration20270101T143157AdminActionsAudience,
];

export {
  Migration20260507T142354AdminActionsInit,
  Migration20261030T145645AdminActionsKeywordsKey,
  Migration20261209T120000AdminActionsWhenSetting,
  Migration20261228T050319AdminActionsRequiredPermissions,
  Migration20270101T143157AdminActionsAudience,
};
