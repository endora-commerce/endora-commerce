import {
  defineModuleManifest,
  defineModuleSettingsManifest,
  PRODUCT_FEED_SETTING_CODES,
  type ModuleCliCommand,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';

/**
 * Product Feed module — feature 067.
 *
 * Projects the catalogue into provider-shaped feed files (Google Merchant
 * Center, Meta, Amazon, eBay, Allegro), publishes each at a stable tokenised
 * URL the provider fetches anonymously, and regenerates them on a per-feed
 * cron schedule.
 *
 * The module owns its templates, feeds, runs, issues, artefacts and provider
 * taxonomies; every cross-module reach is an injected port wired in
 * `composition.ts`, never a deep import (Principle I).
 */

export const PRODUCT_FEEDS_READ_PERMISSION = 'product_feeds:read';
export const PRODUCT_FEEDS_WRITE_PERMISSION = 'product_feeds:write';

/**
 * Weekly, Monday 04:00 **UTC** (research §R21). Per-feed schedules carry an
 * IANA zone because an operator reasons about "before the shop opens"; nobody
 * reasons about when a taxonomy check runs, so fixing it to UTC removes a DST
 * question with no user-visible payoff.
 */
export const DEFAULT_TAXONOMY_FETCH_CRON = '0 4 * * 1';

/**
 * The providers' own published addresses (FR-090). Shipped as defaults, and
 * overridable per deployment so an installation can point the check at an
 * internal mirror or at a proxy its egress policy permits — which is also the
 * supported answer for a deployment behind a proxy, because Node's global
 * `fetch` ignores `HTTPS_PROXY` and teaching it to would mean a new dependency.
 */
export const DEFAULT_TAXONOMY_SOURCE_URLS = {
  google_merchant: {
    en: 'https://www.google.com/basepages/producttype/taxonomy-with-ids.en-US.txt',
    pl: 'https://www.google.com/basepages/producttype/taxonomy-with-ids.pl-PL.txt',
  },
  meta: {
    en: 'https://www.facebook.com/products/categories/en_US.txt',
    pl: 'https://www.facebook.com/products/categories/pl_PL.txt',
  },
} as const;

export const productFeedsSettingsManifest = defineModuleSettingsManifest({
  moduleCode: 'product_feeds',
  groups: [
    { code: 'product_feeds', name: 'Product feeds' },
    // Feature 067 Phase 11 — the taxonomy revision refresh (research §R24).
    // A group of its own because it is the one place on the platform that
    // decides whether this module opens an outbound socket at all, and it has
    // to disclose the exact addresses before the switch is flipped.
    { code: 'product_feeds_taxonomy', name: 'Taxonomy updates' },
  ],
  settings: [
    {
      // Feature 074 — the operator's activation control. Platform-wide, and
      // never channel-scoped: activation stops at `global_value` →
      // `default_value` by construction.
      code: PRODUCT_FEED_SETTING_CODES.ACTIVATION,
      name: 'Product feeds enabled',
      description:
        'Switches the whole module on or off: the feed admin screens and their API, the public tokenised feed URLs, every scheduled generation and the taxonomy refresh. Nothing is dropped — feeds, templates, category mappings, run history and already-generated files stay in place and resume exactly as before when you switch it back on.',
      groupCode: 'product_feeds',
      valueType: 'boolean',
      defaultValue: true,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.ARTEFACT_RETENTION_COUNT,
      name: 'Generated files kept per feed',
      description:
        'How many previously generated files to keep for each feed, in addition to the one currently published. Older files are deleted after a successful run.',
      groupCode: 'product_feeds',
      valueType: 'number',
      defaultValue: 3,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.MAX_CONCURRENT_RUNS,
      name: 'Maximum concurrent feed generations',
      description:
        'How many feed generations may run at the same time in one worker process. Raise it only when the database and storage backend have headroom.',
      groupCode: 'product_feeds',
      valueType: 'number',
      defaultValue: 2,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.SKIP_SHARE_FAILURE_THRESHOLD,
      name: 'Skipped-item share that fails a run',
      description:
        'Fraction of considered products (0–1) that may be skipped before the run is failed instead of published, so a broken catalogue never replaces a good file.',
      groupCode: 'product_feeds',
      valueType: 'number',
      defaultValue: 0.5,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.STALE_CLAIM_TIMEOUT_MINUTES,
      name: 'Stale run timeout (minutes)',
      description:
        'How long a running generation may go without a heartbeat before it is treated as lost, released and marked failed.',
      groupCode: 'product_feeds',
      valueType: 'number',
      defaultValue: 30,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.RUN_ISSUE_CAP,
      name: 'Recorded issues per run',
      description:
        'Upper bound on the per-item skip/warning records stored for one run. The complete list is still exportable as a separate file.',
      groupCode: 'product_feeds',
      valueType: 'number',
      defaultValue: 1000,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.PUBLIC_FETCH_RATE_LIMIT_PER_MINUTE,
      name: 'Public feed requests per minute',
      description:
        'Rate limit applied to the anonymous feed URL. Providers fetch a feed a few times a day, so a low ceiling is safe.',
      groupCode: 'product_feeds',
      valueType: 'number',
      defaultValue: 60,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.CATEGORY_MAPPING_TREE_LIMIT,
      name: 'Category-mapping tree limit',
      description:
        'Above this many shop categories the category-mapping screen switches from the tree to a paged flat list grouped by parent.',
      groupCode: 'product_feeds',
      valueType: 'number',
      defaultValue: 1000,
    },
    // Feature 070 — delivery. Both are operator policy, unlike the egress and
    // timeout limits in `FEED_DELIVERY_LIMITS`, which are safety floors and
    // therefore deliberately not settings.
    {
      code: PRODUCT_FEED_SETTING_CODES.DELIVERY_MAX_ATTEMPTS,
      name: 'Delivery attempts per generated file',
      description:
        'How many times to try pushing a generated file to the configured server before giving up and notifying an administrator. Attempts are spaced out with an increasing delay. The published link keeps working either way.',
      groupCode: 'product_feeds',
      valueType: 'number',
      defaultValue: 5,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.DELIVERY_TEST_RATE_LIMIT_PER_HOUR,
      name: 'Delivery connection tests per hour',
      description:
        'Ceiling on how often the "Test connection" button may contact a delivery target, per feed. Set to 0 to remove the limit.',
      groupCode: 'product_feeds',
      valueType: 'number',
      defaultValue: 20,
    },

    // -----------------------------------------------------------------------
    // Group `product_feeds_taxonomy` — revision refresh (FR-086 – FR-099).
    //
    // These strings ship in English only: `defineModuleSettingsManifest` has no
    // `nameKey`/`descriptionKey`, unlike manifest actions, so no setting on this
    // platform is translated. The bilingual consent copy therefore lives on the
    // module's own screen, where the module's `en`/`pl` bundle applies
    // (ux-design §2.13).
    // -----------------------------------------------------------------------
    {
      code: PRODUCT_FEED_SETTING_CODES.TAXONOMY_FETCH_ENABLED,
      name: 'Check for new taxonomy revisions',
      description:
        'When on, once per the schedule below the platform downloads the Google and Meta category lists from the addresses below and nothing else. A downloaded list is installed but not used: an administrator promotes it on Product feeds → Taxonomy updates after reading what it would change. Off by default; off means no request is made at all.',
      groupCode: 'product_feeds_taxonomy',
      valueType: 'boolean',
      // FR-087 / research §R24 — a default must not silently change a product's
      // network behaviour, and off must be the state every dev environment and
      // every CI run exercises.
      defaultValue: false,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.TAXONOMY_FETCH_CRON,
      name: 'When to check',
      description:
        'Cron expression, interpreted in UTC. Defaults to Monday at 04:00. These lists change once or twice a year, so checking more often than weekly buys nothing.',
      groupCode: 'product_feeds_taxonomy',
      valueType: 'string',
      defaultValue: DEFAULT_TAXONOMY_FETCH_CRON,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.TAXONOMY_SOURCE_URL_GOOGLE_EN,
      name: 'Google category list (English)',
      description:
        "Address of Google's taxonomy-with-ids.en-US.txt. Point it at an internal mirror or a proxy if this platform cannot reach Google directly. https only.",
      groupCode: 'product_feeds_taxonomy',
      valueType: 'string',
      defaultValue: DEFAULT_TAXONOMY_SOURCE_URLS.google_merchant.en,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.TAXONOMY_SOURCE_URL_GOOGLE_PL,
      name: 'Google category list (Polish)',
      description:
        "Address of Google's taxonomy-with-ids.pl-PL.txt. A revision is installed only when both languages download successfully.",
      groupCode: 'product_feeds_taxonomy',
      valueType: 'string',
      defaultValue: DEFAULT_TAXONOMY_SOURCE_URLS.google_merchant.pl,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.TAXONOMY_SOURCE_URL_META_EN,
      name: 'Meta category list (English)',
      description: "Address of Meta's en_US.txt product category file. https only.",
      groupCode: 'product_feeds_taxonomy',
      valueType: 'string',
      defaultValue: DEFAULT_TAXONOMY_SOURCE_URLS.meta.en,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.TAXONOMY_SOURCE_URL_META_PL,
      name: 'Meta category list (Polish)',
      description:
        "Address of Meta's pl_PL.txt product category file. A revision is installed only when both languages download successfully.",
      groupCode: 'product_feeds_taxonomy',
      valueType: 'string',
      defaultValue: DEFAULT_TAXONOMY_SOURCE_URLS.meta.pl,
    },
    {
      code: PRODUCT_FEED_SETTING_CODES.TAXONOMY_REVISION_RETENTION_COUNT,
      name: 'Category lists kept per provider',
      description:
        'How many revisions to keep. The list in use, the newest one nobody has decided about, and any list still holding a category one of your mappings points at are never deleted, whatever this is set to.',
      groupCode: 'product_feeds_taxonomy',
      valueType: 'number',
      defaultValue: 3,
    },
  ],
});

export const manifest = defineModuleManifest({
  id: 'product_feeds',
  name: 'Product feeds',
  description:
    'Publishes the catalogue of a sales channel as a provider-shaped feed file (Google Merchant Center, Meta, Amazon, eBay, Allegro) at a stable tokenised URL, on a per-feed schedule.',
  version: '1.0.0',
  // FK-driven dependency set (plan.md § Migrations). Every cross-module foreign
  // key this module's tables declare must appear here, or
  // test/unit/db/fk-dependency-drift.test.ts fails.
  dependencies: [
    'admin_notifications',
    'admin_users',
    'assets_library',
    'auth',
    'catalog',
    'credentials',
    'custom_fields',
    'inventory',
    'languages',
    'price_lists',
    'sales_channels',
    'settings',
    'taxes',
  ],
  settings: productFeedsSettingsManifest,
  // Feature 074 (Constitution XVII) — a control this module never had, so an
  // operator could not decline it at all. Outbound feeds to marketplaces and ad
  // platforms are an additional capability in ruling 1's sense: a deployment
  // that sells only through its own storefront publishes none. Default `true`
  // so that merging this changes no deployment's state (FR-012).
  activation: { settingCode: PRODUCT_FEED_SETTING_CODES.ACTIVATION, default: true },
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  /**
   * `specs/202-product-visibility-rules/` D27 (FR-087; threat model TM-22) — an administrator
   * whose product visibility is restricted may not create, duplicate or download a product feed,
   * rotate its token or save its delivery settings. Non-binding: `product_visibility_rules` is
   * deactivatable and off by default, and `product_feeds` must not become undeactivatable with it
   * or require it.
   */
  nonBindingDependencies: [
    {
      moduleId: 'product_visibility_rules',
      name: 'adminProductVisibilityPort',
      kind: 'degrades-without',
      whenAbsent:
        'Product feeds are created, duplicated, rotated, downloaded and delivered as today; no administrator is refused for their product visibility',
      reason:
        'Spec 202 (FR-087): a feed file holds every product of its selection with prices, whatever the ' +
        'administrator may see, so feed create, duplicate, token rotate, both file downloads and the delivery ' +
        'target update refuse an administrator whose role is mapped to a visibility category or fail-closed. ' +
        'Presence is probed in front of the port (`index.ts`, the shared `createDegradingAdminProductVisibility` ' +
        'shell); absent reads as the system scope, so nobody is refused, and a call made while present is never caught.',
    },
  ],
  /**
   * Issue #631 (#86) — the feed form's three state refusals, which were `400
   * VALIDATION_FAILED` with an English `field: message` literal the envelope
   * never replaces. They are this module's first declared codes: the five older
   * `PRODUCT_FEED_*` codes stay with `catalog`, where the deleted prefix chain
   * routed them, and this module raises them with no sentence. Those three
   * carry no tokens: each is one refusal, and its values travel as scalar
   * `details`.
   */
  errorCodes: [
    { code: 'PRODUCT_FEED_CURRENCY_NOT_OFFERED' },
    { code: 'PRODUCT_FEED_LANGUAGE_INACTIVE' },
    { code: 'PRODUCT_FEED_SLUG_TAKEN' },
    { code: 'PRODUCT_FEED_TAXONOMY_SCHEDULE_INVALID' },
    /**
     * Issue #3271 — a feed schedule that can never run. Every raise carries the
     * problem as its token (`CronExpressionProblemCode`), so the sentence names
     * the field that is wrong.
     */
    {
      code: 'PRODUCT_FEED_SCHEDULE_INVALID',
      tokens: [
        'invalid_cron_expression',
        'minute_out_of_range',
        'hour_out_of_range',
        'day_of_month_out_of_range',
        'month_out_of_range',
        'weekday_out_of_range',
        'minute_step_below_one',
        'hour_step_below_one',
        'day_of_month_step_below_one',
        'month_step_below_one',
        'weekday_step_below_one',
        'minute_range_reversed',
        'hour_range_reversed',
        'day_of_month_range_reversed',
        'month_range_reversed',
        'weekday_range_reversed',
        // Issue #2950 — BullMQ 6's cron-parser 5 refuses a value named twice.
        'minute_value_repeated',
        'hour_value_repeated',
        'day_of_month_value_repeated',
        'month_value_repeated',
        'weekday_value_repeated',
        'date_never_occurs',
      ],
    },
  ],
  permissions: [
    {
      code: PRODUCT_FEEDS_READ_PERMISSION,
      label: 'View product feeds',
      description:
        'Allows viewing feeds, feed templates, run history and category mappings. Does not allow downloading a generated file, which carries prices.',
    },
    {
      code: PRODUCT_FEEDS_WRITE_PERMISSION,
      label: 'Manage product feeds',
      description:
        'Allows creating and editing feeds and templates, generating a feed on demand, rotating or revoking its link, downloading generated files, and editing category mappings.',
    },
  ],
  actions: [
    {
      id: 'open-product-feeds',
      labelKey: 'actions.openProductFeeds.label',
      descriptionKey: 'actions.openProductFeeds.description',
      icon: 'Rss',
      targetRoute: '/product-feeds',
      requiredPermission: PRODUCT_FEEDS_READ_PERMISSION,
      keywords: ['feed', 'google merchant', 'meta', 'xml', 'csv'],
      keywordsKey: 'actions.openProductFeeds.keywords',
      weight: 250,
    },
    {
      id: 'create-product-feed',
      labelKey: 'actions.createProductFeed.label',
      descriptionKey: 'actions.createProductFeed.description',
      icon: 'PlusCircle',
      targetRoute: '/product-feeds/new',
      requiredPermission: PRODUCT_FEEDS_WRITE_PERMISSION,
      keywords: ['feed', 'google merchant', 'meta'],
      keywordsKey: 'actions.createProductFeed.keywords',
      weight: 251,
    },
    {
      id: 'open-feed-templates',
      labelKey: 'actions.openFeedTemplates.label',
      descriptionKey: 'actions.openFeedTemplates.description',
      icon: 'FileText',
      targetRoute: '/product-feeds/templates',
      requiredPermission: PRODUCT_FEEDS_READ_PERMISSION,
      keywords: ['template', 'feed', 'xml', 'csv'],
      keywordsKey: 'actions.openFeedTemplates.keywords',
      weight: 252,
    },
    {
      // The import flow has no sidebar entry either — it is reached from the
      // template list — so the palette is the second way in (ux-design §1.2).
      id: 'import-feed-template',
      labelKey: 'actions.importFeedTemplate.label',
      descriptionKey: 'actions.importFeedTemplate.description',
      icon: 'Upload',
      targetRoute: '/product-feeds/templates/import',
      requiredPermission: PRODUCT_FEEDS_WRITE_PERMISSION,
      keywords: ['import', 'template', 'json'],
      keywordsKey: 'actions.importFeedTemplate.keywords',
      weight: 253,
    },
    {
      // The category-mapping screen deliberately has no sidebar entry
      // (ux-design.md §1.1), so the palette is its only discovery path.
      id: 'open-feed-category-mapping',
      labelKey: 'actions.openFeedCategoryMapping.label',
      descriptionKey: 'actions.openFeedCategoryMapping.description',
      icon: 'Layers',
      targetRoute: '/product-feeds/category-mapping',
      // The read code, because that is what opening the screen needs; saving a
      // mapping needs the write one, and the palette row is the way in rather
      // than the save (issue #232).
      requiredPermission: PRODUCT_FEEDS_READ_PERMISSION,
      keywords: ['google merchant', 'meta'],
      keywordsKey: 'actions.openFeedCategoryMapping.keywords',
      weight: 254,
    },
    {
      // The taxonomy-updates screen has no sidebar entry either: it is reached
      // from the category-mapping header, so the palette is its second way in.
      // `Download` is already in `KnownIconNameSchema`, so no icon-map change.
      id: 'open-feed-taxonomy-revisions',
      labelKey: 'actions.openFeedTaxonomyRevisions.label',
      descriptionKey: 'actions.openFeedTaxonomyRevisions.description',
      icon: 'Download',
      targetRoute: '/product-feeds/taxonomy-revisions',
      requiredPermission: PRODUCT_FEEDS_READ_PERMISSION,
      keywords: ['taxonomy update', 'revision'],
      keywordsKey: 'actions.openFeedTaxonomyRevisions.keywords',
      weight: 255,
    },
  ],
});

/**
 * The operator command this module declares: after `SETTINGS_SECRET_ENCRYPTION_KEY`
 * changes, it moves every stored feed token onto the current key.
 */
export const cliCommands: ReadonlyArray<ModuleCliCommand<ModuleContext>> = [
  {
    name: 'reencrypt-secrets',
    summary: 'Re-encrypt every stored feed token under the current key.',
    help: `usage: product_feeds reencrypt-secrets [--dry-run] [--batch-size=<n>]

Re-encrypts every stored feed token under the current SETTINGS_SECRET_ENCRYPTION_KEY,
reading values written under a key listed in SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS.
Idempotent: a value already under the current key is left alone.

  --dry-run         count what would be re-encrypted and write nothing
  --batch-size=<n>  rows per batch (default 500)

Prints how many values were re-encrypted, already current and unreadable, and
exits 1 when any is unreadable: add the key it names to SETTINGS_SECRET_ENCRYPTION_KEY_PREVIOUS before
removing anything.`,
    run: async (context) =>
      (await import('./backend/cli/reencrypt-secrets.js')).reencryptSecrets(context),
  },
];
