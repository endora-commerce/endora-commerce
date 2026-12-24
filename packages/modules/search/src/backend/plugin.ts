import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import { z } from 'zod';
import type {
  CatalogAttributeReadPort,
  CatalogCategoryReadPort,
  CatalogProductAvailabilityPort,
  CatalogProductUrlKeyReadPort,
  CatalogProductReadPort,
  ListingPriceDetailPort,
  OrganizationDetailsPort,
  SettingsAdminAuditContext,
  SettingsAdminPort,
} from '@endora-commerce/contracts';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { SearchIndexer } from './services/search-indexer.js';
import { SearchEventSubscriber } from './services/search-event-subscriber.js';
import { SearchQueryService } from './services/search-query.service.js';
import {
  SearchSuggestService,
  type SuggestionCountConfig,
  DEFAULT_SUGGESTION_COUNT,
  DEFAULT_MINIMUM_QUERY_LENGTH,
} from './services/search-suggest.service.js';
import { LlmToggleService } from './services/llm-toggle.service.js';
import type { CredentialResolvePort } from './services/embedder-config-resolver.js';
import { SearchIndexBusy, type SearchIndexSync } from './services/search-index-sync.js';
import { SearchReindexWorker } from './services/search-reindex-worker.js';
import { SearchPhraseRecorder } from './services/search-phrase-recorder.service.js';
import {
  registerSearchPublicRoutes,
  type SuggestionPricingEnricher,
} from './routes.public.js';
import { registerSearchAdminRoutes } from './routes.admin.js';
import { SettingNotRegistered, SettingOutOfScopeForChannel } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { effectiveState } from '@endora-commerce/platform/kernel';
import { enterSystemScope, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import {
  DEFAULT_INDEX_TASK_TIMEOUT_SECONDS,
  DEFAULT_REINDEX_INTERVAL_MINUTES,
  SEARCH_SETTING_CODES,
} from '../manifest.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Conditions this module has already reported (D-43's warn-once). Module scope
 * and never reset: an out-of-scope setting is a deployment fact, and the reindex
 * timer would otherwise log it on every tick.
 */
const warnedSearchConditions = new Set<string>();

/** A full reindex that lost the index-sync lease part-way (spec 202, re-review W4). */
const isLeaseLost = (err: unknown): boolean => err instanceof Error && err.name === 'SearchIndexLeaseLost';

function warnOnceForSearch(condition: string, message: string): void {
  if (warnedSearchConditions.has(condition)) return;
  warnedSearchConditions.add(condition);
  console.warn(message);
}

/**
 * Composition root for the search module — feature 006.
 *
 * Owns lifecycle for:
 *   - {@link SearchIndexer} — per-channel Meilisearch indexer (foundation 001).
 *   - {@link SearchEventSubscriber} — bridges catalog events + the
 *     `settings.value_changed` reactor (US2) so the per-channel Meilisearch
 *     indexes track Postgres mutations + LLM-mode flips automatically.
 *   - {@link SearchSuggestService} — typeahead popup adapter on top of
 *     {@link SearchQueryService}; reads its per-channel limit and
 *     threshold from Settings when wired (US2).
 *   - {@link LlmToggleService} — cross-setting validating wrapper around
 *     `search.llm.enabled` (US2).
 *
 * Module isolation (Constitution I): catalog publishes
 * `product.*`/`attribute.*` events. Settings publishes
 * `settings.value_changed`. Search subscribes here. Removing this module
 * leaves catalog and settings working — there are no dangling references.
 */

export interface SearchModuleOptions {
  emFactory: () => EntityManager;
  /**
   * Feature 061 — the catalog's composed attribute read model (Principle I).
   * Backs the indexer's searchable/filterable settings + option-label
   * aggregation and the query service's filterable validation.
   */
  catalogAttributeRead: CatalogAttributeReadPort;
  /**
   * Feature 075, Phase C — the product rows the indexer turns into Meilisearch
   * documents, read over `catalog`'s published port instead of out of its
   * table. The edge is the binding `catalog` dependency the manifest declares:
   * with `catalog` off there is nothing to index and the call answers 503.
   */
  catalogProducts: CatalogProductReadPort;
  /**
   * Feature 075 / D-87 — the category assignments and the category subtree the
   * indexer projects, read over `catalog`'s published port instead of out of
   * its `product_categories` / `categories` tables. Same binding `catalog`
   * dependency as `catalogProducts`, and the same answer when it is off.
   */
  catalogCategories: CatalogCategoryReadPort;
  /**
   * Feature 163 — `catalog`'s availability answer: which channel members are
   * effectively on in which channel language, with their effective window and
   * audience (the indexer's documents), and which hits a caller may see at
   * (channel, language) now (the query's hydration). Same binding `catalog`
   * dependency as `catalogProducts`.
   */
  catalogAvailability: Pick<
    CatalogProductAvailabilityPort,
    'describeChannelAvailability' | 'filterAvailable' | 'effectiveOrderRules'
  >;
  /** Feature 163 (T113a, R28) — the effective URL key per channel language, for the result cards' links. */
  catalogUrlKeys: Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
  /**
   * The `sales_channel_products` bridge, through the sanctioned accessor
   * (Constitution XII). Kernel-composed, so it is present for as long as the
   * platform is.
   */
  salesChannelMembership: SalesChannelMembershipPort;
  /**
   * Universal-getter for Settings. Backs the suggest service's per-channel
   * popup-count + minimum-query-length, the `settings.value_changed` →
   * embedder reactor, and the reindex interval.
   *
   * Required since feature 072 (T123). It was optional for "foundation tests
   * that predate Settings", and no such caller was left: both composition
   * roots passed it, and absence silently downgraded the module to manifest
   * defaults with no LLM reactor — a state nothing asked for and nothing
   * detected.
   */
  settingsService: SettingsReadPort;
  /**
   * Feature 058 — resolves the `search.llm.embedder_credentials` reference into
   * the embedder config, falling back per field to the legacy embedder settings.
   * Injected as a narrow port (Principle I).
   */
  credentials: CredentialResolvePort;
  /** Admin Settings write port — drives the `LlmToggleService.toggle` path. */
  settingsAdminService: SettingsAdminPort;
  /** Admin routes mount under `/api/v1/admin/search/*`. */
  requireAdmin: RequireAdminFactory;
  resolveAdminAuditContext: (req: FastifyRequest) => SettingsAdminAuditContext;
  /**
   * Typeahead suggestions carry the per-customer price-list resolution (SKU +
   * image already ride on the summary), so the popup shows the price the
   * searching user would actually pay.
   */
  enrichSuggestionPricing: SuggestionPricingEnricher;
  /**
   * Issue #132 — the pricing engine behind the *result list* (the enricher
   * above covers the typeahead popup). A search hit is a listing and prices
   * through the same chain as the catalogue grid.
   */
  listingPrices: ListingPriceDetailPort;
  /**
   * `organizations`' read model — the customer group the pricing engine keys a
   * group-targeted list on. The enricher above already resolves it for the
   * popup; the result list needs the same row, so a buyer who stops at the
   * suggestions and one who presses Enter are quoted the same figure.
   */
  organizations: OrganizationDetailsPort;
  /**
   * When `true`, the module starts the periodic full-reindex sweep. The
   * composition passes its deployment-role gate (`runWorkers`) here so the
   * sweep only runs in worker/all processes, never in a dedicated
   * `BACKEND_ROLE=api` process — and never in a test harness.
   */
  enableReindexScheduler: boolean;
  /**
   * Spec 202 (research R-22) — where every per-product index update goes: the
   * `searchIndexSync` registration, queued where the composition offers a queue
   * connection and inline where it states it has none. Required: a subscriber
   * built without it would write the index inline beside the drain, which is
   * the second writer R-22 exists to remove.
   */
  indexSync: Pick<SearchIndexSync, 'mark' | 'exclusive' | 'markSettingsDirty' | 'categoryScope' | 'recordCategoryScope'>;
}

export interface SearchModuleHandle {
  indexer: SearchIndexer;
  subscriber: SearchEventSubscriber;
  searchQueryService: SearchQueryService;
  suggestService: SearchSuggestService;
  llmToggleService: LlmToggleService;
  reindexWorker: SearchReindexWorker;
  phraseRecorder: SearchPhraseRecorder;
  /**
   * The cadence the reindex timer reschedules itself on. Exposed because the
   * property worth pinning is "the configured interval is the one used", and a
   * self-rescheduling timer is not a thing a test can ask that of.
   */
  resolveReindexIntervalMinutes: () => Promise<number>;
}

export interface SearchModuleResult {
  plugin: (app: FastifyInstance) => Promise<void>;
  handle: SearchModuleHandle;
}

const numberSchema = z.number();

export function searchModule(options: SearchModuleOptions): SearchModuleResult {
  /**
   * The indexer's Meilisearch task wait, in milliseconds — this module's own
   * setting, read inside the module (composition checklist item 6) and not a
   * knob a composition root resolves on its behalf. It sits here rather than
   * inside `SearchIndexer` for the same reason
   * `resolveReindexIntervalMinutes` does: this is the one place that already
   * holds the module's settings-read idiom, including which two failures may
   * be absorbed.
   *
   * Re-read per wait rather than captured at boot, so raising it during an
   * incident takes effect on the next task instead of on the next restart.
   *
   * Absorbs only what D-43 allows — a setting the reconciler has not written
   * yet, and a channel-scoped override of a platform-wide read. A shape
   * mismatch or a driver error propagates, and so does `ModuleDisabledError`:
   * neither branch below is a status test.
   */
  const resolveIndexTaskTimeoutMs = async (): Promise<number> => {
    try {
      const seconds = await options.settingsService.get(
        SEARCH_SETTING_CODES.INDEX_TASK_TIMEOUT_SECONDS,
        null,
        z.number().int().positive(),
      );
      return seconds * 1000;
    } catch (error) {
      if (error instanceof SettingNotRegistered) {
        return DEFAULT_INDEX_TASK_TIMEOUT_SECONDS * 1000;
      }
      if (error instanceof SettingOutOfScopeForChannel) {
        warnOnceForSearch(
          `out-of-scope:${SEARCH_SETTING_CODES.INDEX_TASK_TIMEOUT_SECONDS}`,
          `[search] setting "${SEARCH_SETTING_CODES.INDEX_TASK_TIMEOUT_SECONDS}" is scoped ` +
            `to specific sales channels, so it has no platform-wide value — falling back ` +
            `to the manifest default (logged once per process).`,
        );
        return DEFAULT_INDEX_TASK_TIMEOUT_SECONDS * 1000;
      }
      throw error;
    }
  };

  const indexer = new SearchIndexer({
    attributeRead: options.catalogAttributeRead,
    products: options.catalogProducts,
    categories: options.catalogCategories,
    channelMembership: options.salesChannelMembership,
    availability: options.catalogAvailability,
    resolveTaskTimeoutMs: resolveIndexTaskTimeoutMs,
    // Issue #2680 — a full reindex records each channel's category scope where the marks are kept.
    categoryScope: options.indexSync,
  });
  // Handlers only: `backend.ts` registers them through `ctx.subscribe`, which
  // is what makes this module's effective state decide whether they run.
  const subscriber = new SearchEventSubscriber({
    emFactory: options.emFactory,
    indexer,
    indexSync: options.indexSync,
    ...(options.settingsService !== undefined
      ? { settingsService: options.settingsService }
      : {}),
    ...(options.credentials !== undefined ? { credentials: options.credentials } : {}),
  });
  const searchQueryService = new SearchQueryService(
    options.catalogProducts,
    options.catalogAttributeRead,
    {},
    options.listingPrices,
    options.organizations,
    options.catalogAvailability,
    options.catalogUrlKeys,
  );

  // Settings-aware suggest config, with fallback to manifest defaults
  // when the resolver fails for any reason (e.g. Redis hiccup,
  // `SettingNotRegistered`). The popup must never 500 because of a
  // Settings glitch.
  const resolveSuggestConfig = async (ctx: {
        resolvedChannel: { id: string };
      }): Promise<SuggestionCountConfig> => {
        const fallback: SuggestionCountConfig = {
          defaultLimit: DEFAULT_SUGGESTION_COUNT,
          minimumQueryLength: DEFAULT_MINIMUM_QUERY_LENGTH,
        };
        try {
          // Feature 053 / FR-002: per-channel settings key off the channel
          // resolved once upstream — no re-resolution here.
          const channelId = ctx.resolvedChannel.id;
          const [defaultLimit, minimumQueryLength] = await Promise.all([
            options.settingsService.get(
              SEARCH_SETTING_CODES.POPUP_SUGGESTION_COUNT,
              channelId,
              numberSchema,
            ),
            options.settingsService.get(
              SEARCH_SETTING_CODES.POPUP_MINIMUM_QUERY_LENGTH,
              channelId,
              numberSchema,
            ),
          ]);
          return { defaultLimit, minimumQueryLength };
        } catch {
          return fallback;
        }
      };

  const suggestService = new SearchSuggestService(searchQueryService, resolveSuggestConfig);

  const llmToggleService = new LlmToggleService(
    options.emFactory,
    options.settingsService,
    options.settingsAdminService,
    options.credentials,
  );

  /**
   * The sweep's cadence is this module's own setting, so it reads it itself
   * rather than taking a resolver from a composition root — which is where the
   * identical `try`/`catch`-to-the-manifest-default lived before T123.
   *
   * Read **platform-wide** (feature 072, D-41). A background reindex is one
   * timer in one process covering every channel's index, so there is no channel
   * whose value it could sensibly take; it used to pass the literal `'default'`,
   * a channel **code** against a `uuid` column, so PostgreSQL rejected every
   * read, the `catch` answered with the constant, and an operator changing the
   * cadence changed nothing.
   *
   * Absorbs only what D-43 allows; a shape mismatch or a driver error
   * propagates to the caller, which logs it and keeps polling.
   */
  const resolveReindexIntervalMinutes = async (): Promise<number> => {
    try {
      return await options.settingsService.get(
        SEARCH_SETTING_CODES.REINDEX_INTERVAL_MINUTES,
        null,
        z.number().int().nonnegative(),
      );
    } catch (error) {
      if (error instanceof SettingNotRegistered) return DEFAULT_REINDEX_INTERVAL_MINUTES;
      if (error instanceof SettingOutOfScopeForChannel) {
        warnOnceForSearch(
          `out-of-scope:${SEARCH_SETTING_CODES.REINDEX_INTERVAL_MINUTES}`,
          `[search] setting "${SEARCH_SETTING_CODES.REINDEX_INTERVAL_MINUTES}" is scoped ` +
            `to specific sales channels, so it has no platform-wide value — falling back ` +
            `to the manifest default (logged once per process).`,
        );
        return DEFAULT_REINDEX_INTERVAL_MINUTES;
      }
      throw error;
    }
  };

  const phraseRecorder = new SearchPhraseRecorder(
    options.emFactory,
    options.settingsService,
  );

  const reindexWorker = new SearchReindexWorker({
    emFactory: options.emFactory,
    indexer,
    exclusive: (reason, work, exclusiveOptions) => options.indexSync.exclusive(reason, work, exclusiveOptions),
  });

  return {
    handle: {
      indexer,
      subscriber,
      searchQueryService,
      suggestService,
      reindexWorker,
      phraseRecorder,
      llmToggleService,
      resolveReindexIntervalMinutes,
    },
    plugin: async (app) => {
      // US1 — typeahead popup feed.
      // US3 — analytics ingest. Both live in routes.public.ts.
      await registerSearchPublicRoutes(app, {
        suggestService,
        phraseRecorder,
        enrichSuggestionPricing: options.enrichSuggestionPricing,
      });
      // US2 — LLM toggle wrapper. Mounts only when the admin gate +
      // settings admin service are both wired (test-server passes them).
      await registerSearchAdminRoutes(app, {
        llmToggleService,
        reindexWorker,
        requireAdmin: options.requireAdmin,
        resolveAdminAuditContext: options.resolveAdminAuditContext,
      });

      // Periodic full Meilisearch reindex (FR — keep the catalogue in sync
      // even when an incremental event was missed). The interval is read
      // from Settings on every tick via a self-rescheduling timer, so an
      // operator changing `search.reindex_interval_minutes` takes effect on
      // the next cycle without a restart. A value <= 0 disables the sweep but
      // the timer keeps polling the setting so it can be re-enabled live.
      if (options.enableReindexScheduler) {
        const DISABLED_POLL_MS = 60_000;
        const isSweepDue = (minutes: number): boolean => Number.isFinite(minutes) && minutes > 0;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stopped = false;
        // Feature 163 (code review W1) — once per process, on the first tick
        // the module is present: bring every existing channel index up to the
        // settings this release's queries name (the availability fields
        // filterable; an index without the 174 `texts` reindexed). Without it an index built
        // before the upgrade refuses every query's availability filter and the
        // listing falls back to Postgres until an operator reindexes. Bounded:
        // one settings read per channel index, an update only where a setting is
        // missing. Here rather than in a boot hook, so it runs where the sweep
        // runs (the process that runs this module's workers), behind the same
        // presence decision and inside the same system scope, and a slow or
        // absent engine delays nothing at boot.
        let querySettingsChecked = false;

        const scheduleNext = (delayMs: number): void => {
          if (stopped) return;
          timer = setTimeout(tick, delayMs);
          if (typeof timer.unref === 'function') timer.unref();
        };

        const tick = (): void => {
          // Presence is decided here, before any work and outside the `try`s
          // below (issue #126). A timer callback has nowhere to throw to, so
          // `ModuleDisabledError` cannot propagate from it and must be decided;
          // asked from inside one of those `try`s, a switched-off module and a
          // failed sweep would land in the same handler.
          //
          // The reschedule is deliberate and is not a leak: this timer *is* the
          // loop, so returning without re-arming would stop the scheduler for
          // the life of the process and no re-enable would bring it back. It is
          // the same shape as the `minutes <= 0` branch below — keep polling,
          // do nothing.
          if (!effectiveState.isPresent('search')) {
            scheduleNext(DISABLED_POLL_MS);
            return;
          }
          void pollOnce()
            .then(scheduleNext)
            .catch((err: unknown) => {
              app.log.error({ err }, 'search reindex tick failed');
              scheduleNext(DISABLED_POLL_MS);
            });
        };

        /**
         * One poll: read the cadence, then enter the system scope only if there
         * is work.
         *
         * Issue #120 — with the sweep disabled this timer still polls every
         * minute, so a re-enable takes effect live, and every poll used to open
         * the system scope first: one `tenant.escape_hatch` row a minute that
         * recorded no access. `search.reindex_interval_minutes` is read
         * **platform-wide** (channel `null`) from `Setting`/`SettingValue`,
         * which are `@GlobalEntity`, so the read touches no organisation's data
         * and needs no widened scope. The scope is entered when the sweep is
         * due or the once-per-process index-settings check is still pending —
         * and when the read fails, because an unknown answer fails toward the
         * audit row: the scoped body then reads again, exactly as it did before.
         */
        const pollOnce = async (): Promise<number> => {
          let interval: { readonly minutes: number } | undefined;
          try {
            interval = { minutes: await resolveReindexIntervalMinutes() };
          } catch {
            // Read again, and reported, inside the scope below.
            interval = undefined;
          }
          if (querySettingsChecked && interval !== undefined && !isSweepDue(interval.minutes)) {
            // Disabled — poll on, so a re-enable takes effect live.
            return DISABLED_POLL_MS;
          }
          // Feature 072 (FR-020), issue #128 — the timer is the entry point, so
          // the scope opens here: the index check and the sweep both query, and
          // outside a scope they would run on whatever tenancy the ambient store
          // happened to hold. It goes around the *work* and not around the guard
          // in `tick`, and the reschedule stays outside it, because this timer is
          // the loop — a tick that failed to re-arm would stop the scheduler for
          // the life of the process. `reindex()` is also reachable from the admin
          // route, where the request's scope is already open and a second one
          // would be wrong; that is why the scope lives at the timer rather than
          // inside the worker.
          return enterSystemScope(
            'search: periodic reindex sweep',
            async (): Promise<number> => {
              if (!querySettingsChecked) {
                querySettingsChecked = true;
                try {
                  // Spec 202 (review checkpoint 4, W3): it may reindex a channel, so it writes
                  // under the index-sync lease; a drain pass holding it means "next poll".
                  const channels = await options.indexSync.exclusive(
                    'search: index settings check',
                    (guard) => indexer.ensureQuerySettings(options.emFactory(), guard),
                    { waitMs: 0 },
                  );
                  if (channels.length > 0) {
                    app.log.info({ channels }, 'search: brought pre-upgrade channel indexes up to the query settings (a pre-174 index is reindexed)');
                  }
                } catch (err) {
                  rethrowIfModuleDisabled(err);
                  if (err instanceof SearchIndexBusy || isLeaseLost(err)) {
                    querySettingsChecked = false;
                    app.log.info({ err }, 'search: the index sync drain holds the index lease; the index settings check runs at the next poll');
                    return DISABLED_POLL_MS;
                  }
                  // The listing already degrades to Postgres for an index that
                  // refuses; the next process start tries again.
                  app.log.warn({ err }, 'search: could not check the channel index settings');
                }
              }
              let minutes = 0;
              if (interval !== undefined) {
                minutes = interval.minutes;
              } else {
                try {
                  minutes = await resolveReindexIntervalMinutes();
                } catch (err) {
                  app.log.error({ err }, 'search reindex: failed to resolve interval setting');
                }
              }
              // Disabled — poll on, so a re-enable takes effect live.
              if (!isSweepDue(minutes)) return DISABLED_POLL_MS;
              try {
                // Spec 202 (review checkpoint 4, W3): under the index-sync lease, without waiting.
                // A drain pass holding it is skip-and-retry: this timer polls again in 60 s
                // (`DISABLED_POLL_MS`), the cadence it already keeps after a failed sweep.
                const result = await reindexWorker.reindex({ waitMs: 0 });
                app.log.info({ result }, 'search reindex sweep completed');
              } catch (err) {
                rethrowIfModuleDisabled(err);
                if (err instanceof SearchIndexBusy) {
                  app.log.info({ err }, 'search reindex sweep skipped: the index sync drain holds the index lease; retrying in 60 s');
                  return DISABLED_POLL_MS;
                }
                if (isLeaseLost(err)) {
                  // It wrote in place and stopped part-way: the indexes are not whole until it reruns.
                  app.log.error({ err }, 'search reindex sweep failed: it lost the index lease part-way; retrying in 60 s');
                  return DISABLED_POLL_MS;
                }
                app.log.error({ err }, 'search reindex sweep failed');
              }
              return minutes * 60_000;
            },
            { entryPoint: 'interval' },
          );
        };

        // Kick off the first poll without an immediate reindex at boot.
        scheduleNext(DISABLED_POLL_MS);
        app.addHook('onClose', async () => {
          stopped = true;
          if (timer) clearTimeout(timer);
        });
      }
    },
  };
}
