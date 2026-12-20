import { defineModuleManifest } from '@endora-commerce/contracts';

/**
 * URL redirects — `specs/213-url-redirects/` (issue #2666).
 *
 * Redirect rules per sales channel (or all channels) and optionally per language: exact, prefix
 * and segment-pattern sources, statuses 301/302/307/308/410, and targets that are a path, an
 * allowed `https://` address or an entity resolved to its current address. The storefront
 * applies them from a compiled per-channel map; the module also records automatic redirects when
 * a category or CMS page moves, logs "not found" paths and tests a map against a storefront.
 */
export const manifest = defineModuleManifest({
  id: 'url_redirects',
  name: 'URL redirects',
  // The platform modules screen renders this sentence verbatim beside the switch, so what
  // switching the module off withdraws is said here (Principle XVII).
  description:
    'Redirects from old storefront addresses to their new pages, automatic redirects when a category or CMS page moves, a log of addresses that were not found, and a redirect tester. Switching it off stops every redirect rule on the storefront, logs nothing and creates no automatic redirect; the rules are kept and apply again when it is switched back on. Product and blog redirects are not affected.',
  version: '1.0.0',
  // `auth` owns the `requireAdmin` port the admin routes are gated by. `settings` owns
  // `settingWriteValidatorRegistry`, into which the host-list validators are pushed at boot, and
  // cannot be switched off — so the edge binds nothing an operator could flip (the `analytics`
  // precedent). `settingsReadPort` is the host's contribution, not a module port. `_i18n` owns
  // `adminI18nService`, through which an import report's sentences are worded in the request's
  // language (T081a); it cannot be switched off either.
  //
  // **Not** `seo` (ruling OQ-1: the two are independent switches) and **not** `catalog`, `cms` or
  // `blog`: entity targets and automatic moves go through `urlAddressSourceRegistry`, which those
  // modules push into (`contracts/events-and-ports.md` §3–§4, research R-8).
  dependencies: ['_i18n', 'auth', 'settings'],
  // Administrator names beside an id (213 T160, owner ruling): read by id, and the id stays when
  // `admin_users` is absent. Not in `dependencies`.
  nonBindingDependencies: [
    {
      moduleId: 'admin_users',
      name: 'adminUserReadPort',
      kind: 'degrades-without',
      whenAbsent: 'Bulk deletions and redirect tester runs name the administrator by id instead of by name.',
      reason:
        "Spec 213 T160 (owner ruling): the Bulk deletions screen and tester runs show who acted. Names are admin_users' rows, read through adminUserReadPort.findByIds, once per page, deleted administrators included. Presence is probed before the port is resolved (services/admin-names.ts); absent, the name fields are null and the id stays. A call made while present is never caught.",
    },
  ],
  settings: {
    moduleCode: 'url_redirects',
    groups: [{ code: 'url_redirects', name: 'URL redirects' }],
    settings: [
      {
        // The operator's activation control. Platform-wide. On by default (ruling OQ-3): an
        // instance with no rules answers every storefront request exactly as before.
        code: 'url_redirects.enabled',
        name: 'URL redirects enabled',
        description:
          'While off, no redirect rule applies, no missing address is logged and no automatic redirect is made. Nothing is deleted.',
        groupCode: 'url_redirects',
        valueType: 'boolean',
        defaultValue: true,
      },
      {
        code: 'url_redirects.case_sensitive',
        name: 'Case-sensitive addresses',
        description:
          'When on, a rule matches only an address with the same capital and small letters. Old shops and search engines mix both.',
        groupCode: 'url_redirects',
        valueType: 'boolean',
        defaultValue: false,
      },
      {
        code: 'url_redirects.automatic_enabled',
        name: 'Automatic redirects',
        description:
          'When a category or CMS page gets a new address, its old address redirects to the new one.',
        groupCode: 'url_redirects',
        valueType: 'boolean',
        defaultValue: true,
      },
      {
        // Exact host names, one per line; validated by the write validator this module
        // contributes (`services/host-list-validator.ts`, research R-6, R-17).
        code: 'url_redirects.allowed_external_hosts',
        name: 'Allowed external hosts',
        description:
          'Hosts outside your sales channels a redirect may send visitors to, one per line. No wildcards and no IP addresses.',
        groupCode: 'url_redirects',
        valueType: 'string',
        multiline: true,
        defaultValue: '',
      },
      {
        code: 'url_redirects.not_found_log_enabled',
        name: 'Log addresses that were not found',
        description:
          'Records storefront addresses that answered "not found", with how often and when. No visitor data is stored.',
        groupCode: 'url_redirects',
        valueType: 'boolean',
        defaultValue: true,
      },
      {
        // 7 – 365, enforced by the same write validator.
        code: 'url_redirects.not_found_retention_days',
        name: 'Keep not-found addresses for (days)',
        description: 'An address not requested again for this many days leaves the log. Between 7 and 365.',
        groupCode: 'url_redirects',
        valueType: 'number',
        defaultValue: 90,
      },
      {
        code: 'url_redirects.tester_allowed_hosts',
        name: 'Tester allowed hosts',
        description:
          'Other storefront hosts the redirect tester may call, one per line. The channel\'s own storefront is always allowed.',
        groupCode: 'url_redirects',
        valueType: 'string',
        multiline: true,
        defaultValue: '',
      },
      {
        code: 'url_redirects.tester_basic_auth',
        name: 'Tester basic credentials',
        description:
          'user:password the tester sends to a storefront behind basic authentication, only to the address the test starts from.',
        groupCode: 'url_redirects',
        valueType: 'secret',
        defaultValue: '',
      },
    ],
  },
  // `contracts/admin-api.md` §5. Each has its sentence under `errors.<CODE>` in `i18n/{en,pl}.json`.
  errorCodes: [
    { code: 'URL_REDIRECT_RULE_NOT_FOUND' },
    { code: 'URL_REDIRECT_SOURCE_INVALID' },
    { code: 'URL_REDIRECT_SOURCE_PROTECTED' },
    { code: 'URL_REDIRECT_SOURCE_TAKEN' },
    { code: 'URL_REDIRECT_SOURCE_REGEX_NOT_SUPPORTED' },
    { code: 'URL_REDIRECT_PATTERN_INVALID' },
    { code: 'URL_REDIRECT_TARGET_INVALID' },
    { code: 'URL_REDIRECT_TARGET_OFFSITE' },
    { code: 'URL_REDIRECT_TARGET_ENTITY_NOT_FOUND' },
    // `preexisting`: a loop already in force that the change would lead into (review of #2726 delta, D3).
    { code: 'URL_REDIRECT_LOOP', tokens: ['preexisting'] },
    // `keep_remainder`: a keep-the-rest prefix into a non-prefix rule (research R-12 amendment N2).
    { code: 'URL_REDIRECT_CHAIN', tokens: ['keep_remainder'] },
    { code: 'URL_REDIRECT_SHADOWS_LIVE_PAGE' },
    { code: 'URL_REDIRECT_LIMIT_REACHED' },
    { code: 'URL_REDIRECT_LANGUAGE_NOT_SERVED' },
    { code: 'URL_REDIRECT_VERSION_CONFLICT' },
    { code: 'URL_REDIRECT_SOURCE_CASE_VARIANT' },
    { code: 'URL_REDIRECT_CASE_VARIANTS_EXIST' },
    { code: 'URL_REDIRECT_IMPORT_NOT_REVERTIBLE' },
    { code: 'URL_REDIRECT_BULK_CHANGE_IN_PROGRESS' },
    { code: 'URL_REDIRECT_TEST_HOST_NOT_ALLOWED' },
    { code: 'URL_REDIRECT_TEST_LIMIT_REACHED' },
    // The undo of a bulk delete (`contracts/admin-api.md` §2a, owner ruling OD-1).
    { code: 'URL_REDIRECT_OPERATION_NOT_FOUND' },
    { code: 'URL_REDIRECT_OPERATION_ALREADY_UNDONE' },
  ],
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  permissions: [
    { code: 'url_redirects:read', label: 'View URL redirects, the not-found log and tester runs' },
    {
      code: 'url_redirects:write',
      label: 'Create, import and delete URL redirects; run the tester against a storefront',
      // Issues #177 and #2722 (advisory, D-175) — a rule's entity target is
      // chosen with the shared product, category and CMS page pickers.
      requires: ['catalog:read', 'cms.read'],
    },
  ],
  // Principle XVI — research R-17.
  actions: [
    {
      id: 'open-url-redirects',
      labelKey: 'actions.openUrlRedirects.label',
      descriptionKey: 'actions.openUrlRedirects.description',
      icon: 'Signpost',
      targetRoute: '/url-redirects',
      requiredPermission: 'url_redirects:read',
      keywords: ['redirect', 'redirects', '301', 'url', 'old address', 'migration'],
      keywordsKey: 'actions.openUrlRedirects.keywords',
      weight: 115,
    },
    {
      id: 'new-url-redirect',
      labelKey: 'actions.newUrlRedirect.label',
      descriptionKey: 'actions.newUrlRedirect.description',
      icon: 'Signpost',
      targetRoute: '/url-redirects/new',
      requiredPermission: 'url_redirects:write',
      keywords: ['new redirect', 'add redirect', '301'],
      keywordsKey: 'actions.newUrlRedirect.keywords',
      weight: 105,
    },
    {
      id: 'open-not-found-log',
      labelKey: 'actions.openNotFoundLog.label',
      descriptionKey: 'actions.openNotFoundLog.description',
      icon: 'Signpost',
      targetRoute: '/url-redirects/not-found',
      requiredPermission: 'url_redirects:read',
      keywords: ['404', 'not found', 'broken links'],
      keywordsKey: 'actions.openNotFoundLog.keywords',
      weight: 95,
    },
    {
      id: 'open-redirect-tester',
      labelKey: 'actions.openRedirectTester.label',
      descriptionKey: 'actions.openRedirectTester.description',
      icon: 'Signpost',
      targetRoute: '/url-redirects/tester',
      requiredPermission: 'url_redirects:read',
      keywords: ['redirect test', 'check redirects', 'migration test'],
      keywordsKey: 'actions.openRedirectTester.keywords',
      weight: 90,
    },
  ],
  activation: { settingCode: 'url_redirects.enabled', default: true },
});
