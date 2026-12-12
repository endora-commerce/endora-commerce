/**
 * The `./migrations` subpath — every migration class this module owns, as one
 * ordered `migrations` array.
 *
 * The array is what the platform reads when this module is **installed**:
 * `src/packages/package-runtime.ts` takes `exported['migrations']` and refuses
 * the package outright when it is absent (D-168).
 *
 * **Four classes**: the first creates the `translation_bundles` table together
 * with the `translation_bundles_version_seq` sequence; the second (spec 206)
 * creates `translation_overrides` and `translation_overrides_revision_seq`; the
 * third (spec 206 WP-3) adds `base_forms_at_save` and replaces that sequence
 * with the `translation_override_revision` counter row; the fourth (spec 206
 * WP-7) creates `translation_catalogue_snapshots`, the storefront catalogue's stored copy. Their position relative to every other module's is decided
 * by the manifest `dependencies` graph (feature 081); the timestamp orders this
 * module's own migrations and nothing else.
 *
 * The **named** export stays beside the array. `db/migrations-registry.generated.ts`
 * imports the class by name from this specifier, and a migration class name is
 * contract in a way an entity class name is not: `mikro_orm_migrations` persists
 * it, so it is a string every already-migrated database holds.
 */

import { Migration20260507T091405I18nAdminI18nInit } from './20260507T091405_i18n_admin_i18n_init.js';
import { Migration20261209T171345I18nTranslationOverrides } from './20261209T171345_i18n_translation_overrides.js';
import { Migration20261210T060732I18nTranslationOverrideEditor } from './20261210T060732_i18n_translation_override_editor.js';
import { Migration20261210T083701I18nTranslationCatalogueSnapshots } from './20261210T083701_i18n_translation_catalogue_snapshots.js';

export const migrations = [
  Migration20260507T091405I18nAdminI18nInit,
  Migration20261209T171345I18nTranslationOverrides,
  Migration20261210T060732I18nTranslationOverrideEditor,
  Migration20261210T083701I18nTranslationCatalogueSnapshots,
];

export {
  Migration20260507T091405I18nAdminI18nInit,
  Migration20261209T171345I18nTranslationOverrides,
  Migration20261210T060732I18nTranslationOverrideEditor,
  Migration20261210T083701I18nTranslationCatalogueSnapshots,
};
