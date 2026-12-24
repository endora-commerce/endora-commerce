import type { SeoEntityType, SitemapAdminState, SitemapAdvertised, SitemapChannelStatus } from '@endora-commerce/contracts';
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
