import { ANALYTICS_REPORTING_TIME_ZONE_SETTING, defineModuleManifest } from '@endora-commerce/contracts';

/**
 * Analytics module — manifest backfill (Module Lifecycle, feature 018).
 *
 * Predates the lifecycle system; this manifest is the static record
 * required so the module participates in the registry. No install /
 * uninstall hook today — the module's schema is owned by earlier
 * platform-wide migrations.
 */
export const manifest = defineModuleManifest({
  id: 'analytics',
  name: 'Analytics',
  description:
    'Server-side analytics aggregation and dashboard data feeds.',
  version: '1.0.0',
  // Feature 072 (wave 1) — the admin summary route is gated by `requireAdmin`,
  // which `auth` owns. With `auth` absent the route cannot be guarded at all,
  // so this is a hard edge rather than a degraded mode.
  //
  // `settings` owns `settingWriteValidatorRegistry`, into which the reporting
  // time zone's validator is pushed at boot (owner decisions 2026-10-27,
  // #465). It cannot be switched off, so the edge binds nothing an operator
  // could flip.
  dependencies: ['auth', 'customer_accounts', 'settings'],
  permissions: [{ code: 'analytics:read', label: 'View analytics dashboards' }],
  // Feature 091, Phase 4 — the module owns its admin surface, so it owns the
  // strings that surface is labelled with. `nav.analytics.label` replaces the
  // shared bundle's `appShell.nav.analytics`, and the dashboard's own copy
  // moved here verbatim out of `_i18n`'s `analytics.*` block.
  i18n: { bundlesDir: 'i18n' },
  docs: { dir: 'docs' },
  // Principle XVI. The module has had an admin screen and a sidebar entry since
  // feature 018 and has never been reachable under ⌘K — sidebar-only, which the
  // principle says is not enough. The gap is repaired in the merge request that
  // makes the surface the module's, because the palette entry is the one half
  // of that surface no admin-side test can answer for: it is resolved by the
  // server from this declaration against the effective enabled-set, which is
  // what makes the off-state proof in
  // `backend/test/integration/analytics/off-state.test.ts` possible at all.
  actions: [
    {
      id: 'open-analytics',
      labelKey: 'actions.openAnalytics.label',
      descriptionKey: 'actions.openAnalytics.description',
      icon: 'LineChart',
      targetRoute: '/analytics',
      requiredPermission: 'analytics:read',
      keywords: ['analytics', 'dashboard', 'events'],
      keywordsKey: 'actions.openAnalytics.keywords',
      weight: 230,
    },
  ],
  settings: {
    moduleCode: 'analytics',
    groups: [{ code: 'analytics', name: 'Analytics' }],
    settings: [
      {
        // Feature 073 — the operator's activation control. Platform-wide,
        // never channel-scoped: activation is not a per-channel question.
        code: 'analytics.enabled',
        name: 'Analytics enabled',
        description:
          'Switches server-side analytics on or off. While off nothing is ingested, the dashboards and their API are gone, and no event is forwarded to GA4. Nothing is deleted — the events already collected are preserved and reappear when you switch it back on.',
        groupCode: 'analytics',
        valueType: 'boolean',
        defaultValue: true,
      },
      {
        // Owner decisions 2026-10-27 (#465): the calendar reports count days
        // in, owned here so no single reporting module owns it. Projects and
        // CRM analytics read it through `reportingTimeZonePort` (#474).
        // Validated as an IANA zone (`services/reporting-time-zone.ts`).
        code: ANALYTICS_REPORTING_TIME_ZONE_SETTING,
        name: 'Reporting time zone',
        description:
          'The IANA time zone (e.g. Europe/Warsaw) in which reports count days and months. Default UTC.',
        groupCode: 'analytics',
        valueType: 'string',
        defaultValue: 'UTC',
      },
    ],
  },
  // `specs/conventions/module-activation.md` — keepsPersonalDataWhileOff: the anonymisation
  // subscriber and the daily pass are gated by presence, so an erasure that falls due while this
  // module is off waits for its next pass after it is switched on again.
  activation: { settingCode: 'analytics.enabled', default: true, keepsPersonalDataWhileOff: true },
  /** Issue #3942 — run from `customer_account.anonymized.v1` and a daily pass, with no field set behind it. */
  erasureActions: ['analytics_event.erase_for_account'],
  /**
   * `specs/192-organization-merge/` T056 — in an Organization merge the loser's events move to the
   * survivor (OQ-12), as a trailing step of 500-row batches that does not hold the merge's
   * completion (R-16) (`participant-dispositions.md` §A).
   */
  merge: {
    participates: [
      {
        host: 'organization',
        key: 'events',
        phase: 'records',
        trailing: true,
        batchSize: 500,
        references: [{ entity: 'AnalyticsEvent', property: 'organizationId', disposition: 're_point' }],
      },
    ],
  },
});
