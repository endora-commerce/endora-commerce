import { defineModuleManifest } from '@endora-commerce/contracts';

/**
 * Filter landing pages — `specs/218-filter-landing-pages/` (issue #2668).
 *
 * Operators define, on one sales channel, a category plus 1 – 8 attribute values, with one version
 * per channel language carrying a slug, a title, a meta description, a heading and two Page Builder
 * documents. The reference storefront serves each version at `/c/<category key>/<slug>`.
 */
export const manifest = defineModuleManifest({
  id: 'filter_landing_pages',
  name: 'Filter landing pages',
  // The platform modules screen renders this sentence verbatim beside the switch, so what
  // switching the module off withdraws — and how landing pages are retired — is said here
  // (ruling OQ-9, FR-052; `module.description` in `i18n/{en,pl}.json` carries it too).
  description:
    'Filter landing pages: chosen filter combinations of a category, each with its own address and content. Switching it off makes every landing page address answer "not found"; to retire landing pages, import redirect rules for their addresses into URL redirects first.',
  version: '1.0.0',
  // `auth` owns the `requireAdmin` port the admin routes are gated by; `catalog` owns categories,
  // attributes and the product filter port; `settings` stores the activation setting;
  // `assets_library` answers which files a document may embed and refuses deleting one in use. All
  // are non-deactivatable, so the binding edges cost no operator a switch (research R-1). For the
  // import, `_i18n` words its report and `admin_roles` answers whether the importing administrator
  // may read the catalogue; neither can be switched off either.
  dependencies: ['_i18n', 'admin_roles', 'assets_library', 'auth', 'catalog', 'settings'],
  nonBindingDependencies: [
    {
      moduleId: 'seo',
      name: 'seoSitemapSourceRegistry',
      kind: 'contributes-to',
      reason:
        'Lists this module’s landing pages in each channel’s sitemap: a push, from its contribution-only ' +
        'boot hook, of the `landing` source. Nothing is read back. Not `dependencies`: either module ' +
        'may be switched off without the other.',
    },
    {
      moduleId: 'url_redirects',
      name: 'urlAddressSourceRegistry',
      kind: 'contributes-to',
      reason:
        'A push, from this module’s contribution-only boot hook, of the `filter_landing_page` address ' +
        'source (research R-9): URL redirects records an automatic redirect from a landing page’s former ' +
        'address after a slug or category key change, and may target a landing page. Nothing is read ' +
        'back: the registry lists only sources whose module is effectively present. Not ' +
        '`dependencies`: either module may be switched off without the other.',
    },
    {
      moduleId: 'url_redirects',
      name: 'urlRedirectRuleReadPort',
      kind: 'degrades-without',
      whenAbsent: 'No warning is given when a landing page address is a URL redirect rule source.',
      reason:
        '`specs/218-filter-landing-pages/` T073 (FR-031, research R-10). A landing page save asks, before ' +
        'its Command, which URL redirects rules already start at the addresses it gives the page, and ' +
        'answers 428 until the operator accepts them. Read only after URL redirects is found present; ' +
        'without it there is no warning and no 428.',
    },
  ],
  settings: {
    moduleCode: 'filter_landing_pages',
    groups: [{ code: 'filter_landing_pages', name: 'Filter landing pages' }],
    settings: [
      {
        // The operator's activation control, platform-wide. On by default (ruling OQ-10): while no
        // landing page exists the storefront answers exactly as before. The filtered-listing
        // robots setting is `seo`'s, not this module's (ruling OQ-2 (b), research R-18).
        code: 'filter_landing_pages.enabled',
        name: 'Filter landing pages enabled',
        description:
          'While off, landing page addresses answer "not found" and no category redirects to a landing page. Nothing is deleted.',
        groupCode: 'filter_landing_pages',
        valueType: 'boolean',
        defaultValue: true,
      },
    ],
  },
  // `contracts/storefront-api.md` §6. Each has its sentence under `errors.<CODE>` in `i18n/{en,pl}.json`.
  errorCodes: [
    { code: 'FILTER_LANDING_PAGE_NOT_FOUND' },
    { code: 'FILTER_LANDING_PAGE_DUPLICATE_FILTERS', tokens: ['holder_unknown'] },
    { code: 'FILTER_LANDING_PAGE_SLUG_TAKEN', tokens: ['holder_unknown'] },
    { code: 'FILTER_LANDING_PAGE_CODE_TAKEN' },
    { code: 'FILTER_LANDING_PAGE_SLUG_INVALID' },
    { code: 'FILTER_LANDING_PAGE_FILTER_INVALID' },
    { code: 'FILTER_LANDING_PAGE_LANGUAGE_NOT_OFFERED' },
    { code: 'FILTER_LANDING_PAGE_CATEGORY_UNKNOWN' },
    { code: 'FILTER_LANDING_PAGE_LIMIT_REACHED' },
    { code: 'FILTER_LANDING_PAGE_VERSION_CONFLICT' },
    { code: 'FILTER_LANDING_PAGE_REDIRECT_CONFIRMATION_REQUIRED' },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  permissions: [
    // No `requires`: the screens read channels, categories and attributes through this module's own
    // routes, so these two codes are enough to work with landing pages.
    { code: 'filter_landing_pages:read', label: 'View filter landing pages' },
    { code: 'filter_landing_pages:write', label: 'Manage filter landing pages' },
  ],
  // Constitution XVI: the list and a new page are reachable under the command palette.
  actions: [
    {
      id: 'open-filter-landing-pages',
      labelKey: 'actions.openFilterLandingPages.label',
      descriptionKey: 'actions.openFilterLandingPages.description',
      icon: 'Search',
      targetRoute: '/filter-landing-pages',
      requiredPermission: 'filter_landing_pages:read',
      keywords: ['landing pages', 'landing page', 'filter', 'facet', 'seo'],
      keywordsKey: 'actions.openFilterLandingPages.keywords',
      weight: 90,
    },
    {
      id: 'new-filter-landing-page',
      labelKey: 'actions.newFilterLandingPage.label',
      descriptionKey: 'actions.newFilterLandingPage.description',
      icon: 'Search',
      targetRoute: '/filter-landing-pages/new',
      requiredPermission: 'filter_landing_pages:write',
      keywords: ['new landing page', 'add landing page', 'seo'],
      keywordsKey: 'actions.newFilterLandingPage.keywords',
      weight: 85,
    },
  ],
  activation: { settingCode: 'filter_landing_pages.enabled', default: true },
});
