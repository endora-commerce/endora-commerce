import { defineModuleManifest } from '@endora-commerce/contracts';

/**
 * SEO module — manifest backfill (Module Lifecycle, feature 018).
 *
 * Predates the lifecycle system; this manifest is the static record
 * required so the module participates in the registry. No install /
 * uninstall hook today — the module's schema is owned by earlier
 * platform-wide migrations.
 */
export const manifest = defineModuleManifest({
  id: 'seo',
  name: 'SEO',
  // The platform modules screen renders this sentence verbatim beside the
  // switch, so what switching the module off withdraws is said here
  // (`specs/144-seo-search-engine-robots/`, FR-033), the sitemap and its
  // `Sitemap:` line included (`specs/217-sitemap-index/`, FR-074).
  description:
    // Spec 220 adds the page directives: every page's own robots directive and canonical override.
    "SEO metadata, the generated sitemap, the search engine robots settings and llms.txt. Switching it off withdraws the default robots directive from every storefront response, so a sales channel set to noindex becomes indexable again, and the \"do not index\" directive from filtered listings; it also withdraws every channel's sitemap and the Sitemap: line in robots.txt, so search engines lose the shop's sitemap-based discoverability; custom robots.txt instructions, llms.txt and every page's own robots directive and canonical override are withdrawn with it, and nothing is deleted.",
  version: '1.0.0',
  // `auth` owns the `requireAdmin` port the admin routes are gated by. Feature
  // 072 made it a container resolution rather than a constructor argument.
  //
  // `catalog` arrived with feature 075 Phase C and is **binding**: the meta-tag
  // resolver describes its pages, and a sitemap that silently drops every
  // product URL still parses as a sitemap, and a crawler cannot tell it from a
  // shop that genuinely sells nothing. Refusing is the honest answer.
  //
  // `cms` was binding for the sitemap's sake too, until its pages became a
  // source `cms` contributes (spec 217): see its entry below.
  dependencies: ['auth', 'catalog'],
  nonBindingDependencies: [
    {
      moduleId: 'cms',
      name: 'cmsPageReadPort',
      kind: 'degrades-without',
      whenAbsent:
        'CMS pages get no meta tags and are withheld from the sitemap, which stays served. The SEO ' +
        'metadata sheet is not offered, and undoing its import names no CMS page by key.',
      reason:
        'Spec 217 (FR-075, ruling NF-3). SEO reads a CMS page only to describe it or to edit its ' +
        'metadata, and with CMS absent there is no such page: presence is asked before the port, ' +
        'and the answer is 404, as for a page that does not exist. The sitemap does not read this ' +
        'port at all — its CMS pages come from the source `cms` contributes, which is not listed ' +
        'while `cms` is off.',
    },
    {
      moduleId: 'url_redirects',
      name: 'urlRedirectMapPort',
      kind: 'degrades-without',
      // `specs/213-url-redirects/contracts/events-and-ports.md` §5.
      whenAbsent: 'Sitemaps list every address as before; nothing redirects while URL redirects is off.',
      reason:
        'Spec 213 (FR-038, research R-11). The sitemap omits the addresses a public URL redirect ' +
        'rule would redirect, asking the map port once per generation in booleans. Presence is ' +
        'asked before the port is resolved, so with URL redirects absent nothing is omitted — ' +
        'which is right, because nothing redirects, and a canonical override whose target redirects is not ' +
        'active (spec 220). Not `dependencies`: the two modules are independent switches (ruling OQ-1).',
    },
    {
      moduleId: 'admin_users',
      name: 'adminUserReadPort',
      kind: 'degrades-without',
      whenAbsent: 'The list of SEO metadata imports shows no administrator name.',
      reason:
        'Spec 216 (FR-030). The list of imports says who imported. The name is read by id through ' +
        'adminUserReadPort.findByIds, once per list, deleted administrators included. Presence is ' +
        'asked before the port is resolved (services/admin-names.ts); absent, the name is null and ' +
        'the id stays. A call made while it is present is never caught.',
    },
  ],
  settings: {
    moduleCode: 'seo',
    groups: [{ code: 'seo', name: 'SEO' }],
    settings: [
      {
        // Feature 073 — the operator's activation control. Platform-wide.
        code: 'seo.enabled',
        name: 'SEO enabled',
        description:
          'While off, the storefront sends no default robots directive or llms.txt: a channel on noindex becomes indexable again.',
        groupCode: 'seo',
        valueType: 'boolean',
        defaultValue: true,
      },
      {
        // `specs/144-seo-search-engine-robots/` — the directive every
        // storefront response of a sales channel carries, on top of what each
        // page declares for itself. Takes an all-channels value and per-channel
        // values like any other setting.
        //
        // The four choices are the directive pairs themselves and they are the
        // stored values. `backend/services/robots-policy.ts` is the one place
        // that reads them; nothing outside this module sees the spelling.
        code: 'seo.default_robots',
        name: 'Default robots',
        description:
          'What search engines are told about every storefront page. It only adds restrictions and applies within minutes.',
        groupCode: 'seo',
        valueType: 'string',
        enumOptions: ['INDEX, FOLLOW', 'NOINDEX, FOLLOW', 'INDEX, NOFOLLOW', 'NOINDEX, NOFOLLOW'],
        defaultValue: 'INDEX, FOLLOW',
      },
      {
        // `specs/218-filter-landing-pages/contracts/seo-listing-robots.md` §1 — whether a category
        // or catalogue listing with two or more filters is `noindex, follow`. An all-channels value
        // and per-channel values. `backend/services/robots-policy.ts` reads the stored tokens.
        // Search results have no setting: their `noindex` is the storefront routes' own.
        code: 'seo.noindex_filtered_listings',
        name: 'Do not index filtered listings',
        description:
          'Listings with two or more filters ask search engines not to index them. Applies within minutes.',
        groupCode: 'seo',
        valueType: 'string',
        enumOptions: ['never', 'two_or_more_filters'],
        defaultValue: 'two_or_more_filters',
      },
      {
        // `specs/144-seo-search-engine-robots/` — text the storefront appends
        // to the `robots.txt` it generates for a sales channel. Empty by
        // default, which is what keeps an untouched instance's file what it
        // was. Takes an all-channels value and per-channel values like any
        // other setting; an empty per-channel value is a value, and gives that
        // channel no custom instructions whatever the all-channels text says.
        //
        // The size limit is not expressible here: it is in bytes, and it is
        // this module's rule, so `backend/services/crawler-text-validator.ts`
        // contributes it to the settings store's write validation.
        code: 'seo.robots_txt_custom',
        name: 'Custom robots.txt instructions',
        description:
          'Rules added after the generated robots.txt rules. To keep pages out of search results, use Default robots.',
        groupCode: 'seo',
        valueType: 'string',
        multiline: true,
        defaultValue: '',
      },
      {
        // `specs/144-seo-search-engine-robots/` — text the storefront appends
        // to the `llms.txt` it generates for a sales channel (FR-024). Empty
        // by default: the file is then the generated part alone. Channel and
        // all-channels values, and the size limit, exactly as for the
        // `robots.txt` text above — one validator answers for both.
        //
        // Whether the file is served at all is not this setting's to say: a
        // channel whose default robots forbids indexing serves none, whatever
        // is written here (FR-027).
        code: 'seo.llms_txt_additional',
        name: 'Additional llms.txt content',
        description:
          'Text added after the generated part of llms.txt, which tells AI assistants about the shop. At most 64 KiB.',
        groupCode: 'seo',
        valueType: 'string',
        multiline: true,
        defaultValue: '',
      },
    ],
  },
  // Feature 091 (Phase 4, batch 8) — this module ships a bundle now: its
  // sidebar entry's `labelKey` is module-relative (R8) and resolves in this
  // module's own namespace. Its screen's copy stays in `_i18n`'s `core`
  // scope, which is batch 4's shape and not a new one.
  // The refusals this module raises; each sentence is `errors.<code>` in
  // `i18n/{en,pl}.json`. A crawler text over the size limit names the limit
  // from the raise's own `details`.
  errorCodes: [
    { code: 'SEO_CRAWLER_TEXT_TOO_LARGE' },
    { code: 'SITEMAP_NOT_BUILT' },
    { code: 'SITEMAP_NOT_ADVERTISED' },
    // Spec 220 — a canonical override cell refused by the admin write (`contracts/directives-api.md` §2).
    { code: 'SEO_CANONICAL_INVALID' },
    // Spec 216 (FR-032) — the undo of an SEO sheet import that is already undone or too old.
    { code: 'SEO_META_IMPORT_NOT_REVERTIBLE' },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  activation: { settingCode: 'seo.enabled', default: true },
  // Principle XVI. `seo` owned a screen and declared no action until
  // `specs/144-seo-search-engine-robots/` (FR-009).
  actions: [
    {
      id: 'open-seo',
      labelKey: 'actions.openSeo.label',
      descriptionKey: 'actions.openSeo.description',
      icon: 'Search',
      targetRoute: '/seo',
      // The code that opens the screen, read-only at least (issue #2926); its meta editor's read.
      requiredPermission: 'catalog:read',
      entryApiRoute: '/api/v1/admin/seo/meta/:entityType/:entityId',
      // Spec 216 (FR-051): Recent imports and their undo live on this screen.
      keywords: ['seo', 'sitemap', 'sitemap index', 'meta', 'search engines', 'noindex', 'canonical', 'seo import', 'seo export'],
      keywordsKey: 'actions.openSeo.keywords',
      weight: 120,
    },
    {
      // The robots settings live on the generic Settings screen, which has no
      // per-group address, so this opens `/settings`.
      //
      // `settings:read`, not `settings:write`: it is the code that screen is
      // gated by, and `check:action-route-permissions` holds a declared code
      // to the one enforced on the action's own target. A reader lands on the
      // settings read-only; changing them still takes `settings:write`.
      id: 'open-search-engine-robots',
      labelKey: 'actions.openSearchEngineRobots.label',
      descriptionKey: 'actions.openSearchEngineRobots.description',
      icon: 'Search',
      targetRoute: '/settings',
      requiredPermission: 'settings:read',
      keywords: ['robots', 'noindex', 'nofollow', 'llms', 'indexing'],
      keywordsKey: 'actions.openSearchEngineRobots.keywords',
      weight: 110,
    },
  ],
});
