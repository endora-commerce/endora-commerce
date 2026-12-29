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

import { Migration20260425T162418CmsPagesInit } from './20260425T162418_cms_pages_init.js';
import { Migration20260505T130214CmsInit } from './20260505T130214_cms_init.js';
import { Migration20260903T101741CmsNamespaceBlockNames } from './20260903T101741_cms_namespace_block_names.js';
import { Migration20260912T094733CmsSalesChannelCmsPages } from './20260912T094733_cms_sales_channel_cms_pages.js';
import { Migration20260912T125709CmsPageBodyAssetRefIndex } from './20260912T125709_cms_page_body_asset_ref_index.js';
import { Migration20261022T163218CmsBrandTokens } from './20261022T163218_cms_brand_tokens.js';
import { Migration20261023T052237CmsPageTreeAndShare } from './20261023T052237_cms_page_tree_and_share.js';
import { Migration20261027T165458CmsPageParentPathInUrl } from './20261027T165458_cms_page_parent_path_in_url.js';
import { Migration20261028T090524CmsPageBreadcrumbsOverlay } from './20261028T090524_cms_page_breadcrumbs_overlay.js';
import { Migration20261029T131218CmsPageTranslations } from './20261029T131218_cms_page_translations.js';
import { Migration20261228T182048CmsFooterPages } from './20261228T182048_cms_footer_pages.js';

export const migrations = [
  Migration20260425T162418CmsPagesInit,
  Migration20260505T130214CmsInit,
  Migration20260903T101741CmsNamespaceBlockNames,
  Migration20260912T094733CmsSalesChannelCmsPages,
  Migration20260912T125709CmsPageBodyAssetRefIndex,
  Migration20261022T163218CmsBrandTokens,
  Migration20261023T052237CmsPageTreeAndShare,
  Migration20261027T165458CmsPageParentPathInUrl,
  Migration20261028T090524CmsPageBreadcrumbsOverlay,
  Migration20261029T131218CmsPageTranslations,
  Migration20261228T182048CmsFooterPages,
];

export {
  Migration20260425T162418CmsPagesInit,
  Migration20260505T130214CmsInit,
  Migration20260903T101741CmsNamespaceBlockNames,
  Migration20260912T094733CmsSalesChannelCmsPages,
  Migration20260912T125709CmsPageBodyAssetRefIndex,
  Migration20261022T163218CmsBrandTokens,
  Migration20261023T052237CmsPageTreeAndShare,
  Migration20261027T165458CmsPageParentPathInUrl,
  Migration20261028T090524CmsPageBreadcrumbsOverlay,
  Migration20261029T131218CmsPageTranslations,
  Migration20261228T182048CmsFooterPages,
};
