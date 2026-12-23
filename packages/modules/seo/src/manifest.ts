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
  // (`specs/144-seo-search-engine-robots/`, FR-033).
  description:
    'SEO metadata, the generated sitemap, the search engine robots settings and llms.txt. Switching it off withdraws the default robots directive from every storefront response, so a sales channel set to noindex becomes indexable again; custom robots.txt instructions and llms.txt are withdrawn with it.',
  version: '1.0.0',
  // `auth` owns the `requireAdmin` port the admin routes are gated by. Feature
  // 072 made it a container resolution rather than a constructor argument.
  //
  // `catalog` and `cms` arrived with feature 075 Phase C. Both edges were
  // always real — the meta-tag resolver and the sitemap read their tables
  // directly — and both are **binding**: a sitemap that silently drops every
  // product or page URL still parses as a sitemap, and a crawler cannot tell
  // it from a shop that genuinely sells nothing. Refusing is the honest
  // answer. Meta tags likewise describe a page a customer can reach, which a
  // switched-off `catalog` or `cms` no longer serves.
  dependencies: ['auth', 'catalog', 'cms'],
  nonBindingDependencies: [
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
        'which is right, because nothing redirects. Not `dependencies`: the two modules are ' +
        'independent switches (ruling OQ-1).',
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
  // The refusals this module raises, their sentences `errors.<code>` in `i18n/{en,pl}.json`: a
  // crawler text over the size limit, which names the limit from the raise's own `details`, and
  // the undo of an SEO sheet import that is already undone or too old (spec 216, FR-032).
  errorCodes: [{ code: 'SEO_CRAWLER_TEXT_TOO_LARGE' }, { code: 'SEO_META_IMPORT_NOT_REVERTIBLE' }],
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
      // The code the screen's own routes are gated by.
      requiredPermission: 'catalog:write',
      // Spec 216 (FR-051): Recent imports and their undo live on this screen.
      keywords: ['seo', 'sitemap', 'meta', 'search engines', 'seo import', 'seo export'],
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
