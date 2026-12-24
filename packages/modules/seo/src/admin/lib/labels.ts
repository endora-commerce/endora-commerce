import type {
  SeoEntityType,
  SeoMetaImportRevertResult,
  SitemapAdminState,
  SitemapAdvertised,
  SitemapChannelStatus,
} from '@endora-commerce/contracts';
import { defineEnumLabels } from '@endora-commerce/admin-kit/lib';

/**
 * The seo module's enum labels (issue #1434). Every key is in the `seo`
 * bundle; read with `useTranslation('seo')`. Typed over the published union,
 * so a new entity type is a type error here until it has a label.
 */
export const seoEntityTypeLabels = defineEnumLabels<SeoEntityType>({
  product: 'entityType.product',
  category: 'entityType.category',
  cms_page: 'entityType.cms_page',
});

/** Why an undo left an override as it is (`seoMetaImportRevertResultSchema`, spec 216 FR-031). */
export const seoImportConflictReasonLabels = defineEnumLabels<SeoMetaImportRevertResult['conflicts'][number]['reason']>({
  changed_since_operation: 'recentImports.conflicts.reason.changed_since_operation',
  missing: 'recentImports.conflicts.reason.missing',
});

/**
 * What Recent imports says of an import, derived from its `revertible` and `undoStatus` (spec 216
 * FR-030): an import whose undo restored nothing and met an override changed since keeps `none` and
 * stays `revertible`; an undo that met only deleted pages is final.
 */
export type SeoImportUndoState = 'revertible' | 'reverted' | 'partiallyReverted' | 'notRevertible';

export const seoImportUndoStateLabels = defineEnumLabels<SeoImportUndoState>({
  revertible: 'recentImports.status.revertible',
  reverted: 'recentImports.status.reverted',
  partiallyReverted: 'recentImports.status.partiallyReverted',
  notRevertible: 'recentImports.status.notRevertible',
});

/**
 * The sitemap's content types (`specs/217-sitemap-index/contracts/admin-api.md` §6). Copy, not a
 * list of types (FR-082): a type is a string a module registered, and one with no label here —
 * spec 218's `landing` until it gets one — is shown by its code.
 */
export const sitemapTypeLabels = defineEnumLabels({
  products: 'sitemap.type.products',
  categories: 'sitemap.type.categories',
  cms: 'sitemap.type.cms',
  blog: 'sitemap.type.blog',
});

/** A channel sitemap's state. An unknown value is shown as itself (D-302). */
export const sitemapStateLabels = defineEnumLabels<SitemapAdminState>({
  not_built: 'sitemap.state.notBuilt',
  queued: 'sitemap.state.queued',
  building: 'sitemap.state.building',
  built: 'sitemap.state.built',
  failed: 'sitemap.state.failed',
});

/** Whether a channel advertises its sitemap, and why not. An unknown value is shown as itself (D-302). */
export const sitemapAdvertisedLabels = defineEnumLabels<SitemapAdvertised>({
  yes: 'sitemap.advertised.yes',
  closed: 'sitemap.advertised.closed',
  noindex: 'sitemap.advertised.noindex',
  origin_unconfigured: 'sitemap.advertised.originUnconfigured',
});

/** Where a channel's storefront address comes from. */
export const storefrontAddressSourceLabels = defineEnumLabels<SitemapChannelStatus['storefrontUrlSource']>({
  setting: 'sitemap.addressSource.setting',
  env: 'sitemap.addressSource.env',
  fallback: 'sitemap.addressSource.fallback',
});
