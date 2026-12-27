import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  CatalogCategoryReadPort,
  CatalogProductAvailabilityPort,
  CatalogProductUrlKeyReadPort,
  CatalogProductReadPort,
  ListingPriceDetailPort,
  OrganizationDetailsPort,
  OrganizationTaxProfilePort,
  SearchQueryPort,
  SearchReindexPort,
  TaxServicePort,
} from '@endora-commerce/contracts';
import { SEARCH_INDEX_PRODUCTS_SYNCED_EVENT, createProductTaxRateResolver } from '@endora-commerce/contracts';
import type { Redis } from 'ioredis';
import type { EventBus } from '@endora-commerce/platform/events';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  lazyPort,
  deferRequireAdmin,
} from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { createSearchQueryPort } from './services/search-query-port.js';
import { createSuggestionPricingEnricher } from './services/suggestion-pricing-enricher.js';
import type { SuggestionPriceResolverPort } from './services/suggestion-pricing-enricher.js';
import { searchModule, type SearchModuleOptions, type SearchModuleResult } from './plugin.js';
import { SEARCH_CATEGORY_CHANGES_COLLECTED_EVENT, type SettingChangedPayload } from './services/search-event-subscriber.js';
import { SearchPhraseRecord } from './entities/search-phrase-record.entity.js';
import { createSearchIndexSync, type SearchIndexSync } from './services/search-index-sync.js';
import { createSearchReindexPort } from './services/search-reindex-port.js';
import type { SearchIndexWriteGuard } from './services/search-indexer.js';
import { createSearchIndexSyncQueue, startSearchIndexSyncWorker } from './workers/search-index-sync-worker.js';

/**
 * `search` — six optional options that were never actually optional (feature
 * 072, wave 2, T123).
 *
 * `settingsService`, `settingsAdminService`, `requireAdmin`, `credentials`,
 * `resolveAdminAuditContext` and `enrichSuggestionPricing` were all declared
 * optional, and both composition roots passed all six. Their absence did not
 * fail — it silently produced a lesser module: manifest-default suggestion
 * limits, no `settings.value_changed` → embedder reactor, no admin routes at
 * all, and a typeahead popup showing list prices to a customer on a price list.
 * The comment on `settingsService` said it was for "foundation tests that
 * predate Settings"; no such caller existed. They are required now.
 *
 * `resolveReindexIntervalMinutes` is deleted rather than converted. It read
 * `search.reindex_interval_minutes` — this module's own setting — and fell back
 * to this module's own manifest default, in a root, so the module "isn't
 * coupled to the settings read API". It resolves a settings port already; the
 * indirection bought nothing and put a module's configuration in a composition.
 *
 * `enableReindexScheduler` stays root-supplied, and that is the opposite call
 * for a reason that has now bitten three conversions: the harness genuinely has
 * no worker role, and deriving it from `BACKEND_ROLE` here would start a
 * periodic Meilisearch sweep in every one of ~225 test files. Which process
 * runs consumers is a deployment decision (Principle X); which setting drives
 * their cadence is the module's.
 *
 * **`searchReindexPort` came home in T143a cluster 6.** `catalog` runs a full
 * reindex as a `search_reindex` bulk operation when an attribute's `searchable`
 * flag flips, and production built a **second** `SearchIndexer` inside a root
 * closure to do it — while `searchModule` was building its own two lines away.
 * That is the `inventory` finding of cluster 2 in a second module: two
 * instances of one service, neither required to agree with the other, and the
 * root's one ungated, so it kept reindexing with `search` switched off.
 */

/** What `search` resolves from the container, and the names it owns. */
export interface SearchCradle {
  readonly emFactory: () => EntityManager;
  readonly requireAdmin: RequireAdminFactory;
  readonly settingsReadPort: SearchModuleOptions['settingsService'];
  readonly settingsAdminService: SearchModuleOptions['settingsAdminService'];
  readonly credentialsService: SearchModuleOptions['credentials'];
  readonly adminAuditActorResolver: SearchModuleOptions['resolveAdminAuditContext'];
  readonly catalogAttributeReadPort: SearchModuleOptions['catalogAttributeRead'];
  /** `price_lists`' resolver, narrowed to what a suggestion needs. */
  readonly pricingService: SuggestionPriceResolverPort;
  /**
   * Whether this composition runs the periodic reindex sweep (Principle X).
   * Root-supplied rather than env-derived: the test harness runs no sweep, and
   * a module should not have to know which of its callers is a test.
   */
  readonly searchRunWorkers: boolean;
  /**
   * The composition's queue connection, or `undefined` where it states it has
   * none (the shared test server). Decides whether index updates are queued.
   */
  readonly moduleQueueRedis: Redis | undefined;
  readonly eventBus: EventBus;
  /**
   * Spec 202 (research R-22) — where every per-product index update goes:
   * marked for the `search.index_sync` drain where `moduleQueueRedis` is
   * there, written at once where it is not. A test opts into the queued path
   * by substituting this name (`moduleOverrides: { searchIndexSync: … }`).
   */
  readonly searchIndexSync: SearchIndexSync;
  readonly search: SearchModuleResult;
  readonly searchHandle: SearchModuleResult['handle'];
  /**
   * A full reindex of every sales-channel index, as the `search:reindex` CLI
   * and the admin "Reindex products" button run it (T143a).
   *
   * The document count is the whole answer a caller needs — `catalog` reports
   * it on the bulk operation — so the port hands back that rather than the
   * per-channel summaries, and no consumer has to know an index uid exists.
   */
  readonly searchReindexPort: SearchReindexPort;
}

export function registerModule(ctx: ModuleContext): void {
  /**
   * `SearchIndexer.syncProducts` over a fresh EntityManager, on the live indexer; the drain hands
   * its lease as `guard`, asked before each enqueue.
   */
  const syncProducts = (productIds: readonly string[], guard?: SearchIndexWriteGuard): Promise<unknown> => {
    const { search, emFactory } = ctx.cradle<SearchCradle>();
    return search.handle.indexer.syncProducts(emFactory(), productIds, undefined, guard);
  };

  ctx.di.register({
    searchIndexSync: ctx
      .asFunction(({ moduleQueueRedis }: SearchCradle): SearchIndexSync =>
        createSearchIndexSync({
          moduleQueueRedis,
          sync: syncProducts,
          log: ctx.log,
          openQueue: (redis, prefix) => createSearchIndexSyncQueue(redis, prefix),
        }),
      )
      .singleton(),
  });

  ctx.di.register({
    search: ctx
      .asFunction(({ emFactory, searchRunWorkers }: SearchCradle): SearchModuleResult =>
        searchModule({
          emFactory,
          enableReindexScheduler: searchRunWorkers,
          catalogAttributeRead: lazyPort<SearchModuleOptions['catalogAttributeRead']>(
            ctx,
            'catalogAttributeReadPort',
          ),
          // Feature 075, Phase C — the indexer's product rows. It read them
          // with `em.find(Product, …)` against `catalog`'s table, which no gate
          // can see; over the port the read answers 503 when `catalog` is off,
          // which is the binding dependency this manifest already declares.
          catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
          // Feature 075 / D-87 — the last two boundary crossings the indexer
          // made in raw SQL: `catalog`'s `product_categories` / `categories`
          // join, and the `sales_channel_products` bridge Principle XII
          // reserves for the membership accessor. A statement names no import
          // specifier, so neither was visible to Phase C.
          catalogCategories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
          // Feature 163 — documents carry availability per channel language,
          // and hydration asks `catalog` again for every hit.
          catalogAvailability: lazyPort<CatalogProductAvailabilityPort>(
            ctx,
            'catalogProductAvailabilityPort',
          ),
          // Feature 163 (T113a, R28) — a result card links to the effective key.
          catalogUrlKeys: lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
          salesChannelMembership: lazyPort<SalesChannelMembershipPort>(
            ctx,
            'salesChannelMembershipPort',
          ),
          settingsService: lazyPort<SearchModuleOptions['settingsService']>(
            ctx,
            'settingsReadPort',
          ),
          settingsAdminService: lazyPort<SearchModuleOptions['settingsAdminService']>(
            ctx,
            'settingsAdminService',
          ),
          credentials: lazyPort<SearchModuleOptions['credentials']>(ctx, 'credentialsService'),
          requireAdmin: deferRequireAdmin(() => ctx.cradle<SearchCradle>().requireAdmin),
          resolveAdminAuditContext: (req) =>
            ctx.cradle<SearchCradle>().adminAuditActorResolver(req),
          // Built here rather than in a root: the enricher is this module's own
          // code, and the only foreign part is the price resolver it wraps.
          enrichSuggestionPricing: createSuggestionPricingEnricher({
            catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            pricingService: lazyPort<SuggestionPriceResolverPort>(ctx, 'pricingService'),
            productTaxRates: createProductTaxRateResolver({
              taxProfiles: lazyPort<OrganizationTaxProfilePort>(ctx, 'organizationTaxProfilePort'),
              taxes: lazyPort<TaxServicePort>(ctx, 'taxService'),
            }),
          }),
          // Issue #132 — the result list prices through the same port the
          // popup already used.
          listingPrices: lazyPort<ListingPriceDetailPort>(ctx, 'pricingService'),
          // ...and, now, the same organisation read the popup already used, so
          // both halves of the search box quote one figure to one buyer.
          organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
          // Spec 202 (R-22) — read per mark, so a substituted registration is
          // the one that answers, and the inline mode's indexer (this module's
          // own) is not resolved while this one is being built.
          indexSync: {
            mark: (productIds, options) => ctx.cradle<SearchCradle>().searchIndexSync.mark(productIds, options),
            exclusive: (reason, work, options) => ctx.cradle<SearchCradle>().searchIndexSync.exclusive(reason, work, options),
            markSettingsDirty: () => ctx.cradle<SearchCradle>().searchIndexSync.markSettingsDirty(),
            categoryScope: (channelId) => ctx.cradle<SearchCradle>().searchIndexSync.categoryScope(channelId),
            recordCategoryScope: (channelId, restricted) =>
              ctx.cradle<SearchCradle>().searchIndexSync.recordCategoryScope(channelId, restricted),
          },
        }),
      )
      .singleton(),
  });

  /**
   * Feature 075, Phase P — the storefront product query.
   *
   * `catalog`'s public listing hands over every query that carries a search
   * phrase, and every listing when `CATALOG_SEARCH_BACKEND=meilisearch`, and
   * serves the rest from Postgres — and today it does so by constructing its **own**
   * `SearchQueryService` in its plugin body, so a composition holds two
   * clients and two attribute-read wirings. This port is the instance
   * `searchModule` already built.
   *
   * The Postgres fallback is a declared `nonBindingDependencies` degrade, not
   * a `catch`: catching there would swallow `ModuleDisabledError` and make a
   * switched-off `search` look like a slow one. Which is why the *other*
   * degrade — an index that refuses or times out — is converted here rather
   * than at the call site: `createSearchQueryPort` turns this module's own
   * `SearchBackendUnavailable` into the `index-unavailable` arm of
   * `SearchListOutcome`, so the consumer reads a field instead of writing the
   * conditional re-throw `check:port-catches` refuses.
   */
  ctx.di.providePort<SearchQueryPort>(
    'searchQueryPort',
    ctx
      .asFunction(({ search }: SearchCradle) =>
        createSearchQueryPort(search.handle.searchQueryService),
      )
      .singleton(),
  );

  ctx.di.providePort(
    'searchHandle',
    ctx.asFunction(({ search }: SearchCradle) => search.handle).singleton(),
  );

  /**
   * A **port**, not a contribution point (D-39): a reindex computes, talks to
   * Meilisearch and rewrites every channel index, so a caller reaching for it
   * while an operator has switched `search` off gets the 503 `MODULE_DISABLED`
   * envelope rather than a sweep nobody asked for.
   *
   * It runs over `search.handle.indexer` — the instance `searchModule` already
   * built — so a composition holds exactly one indexer and one Meilisearch
   * client, whichever entry point triggers the reindex. `reindexProducts`
   * marks the products for the index-sync drain (spec 202, R-22).
   */
  ctx.di.providePort<SearchReindexPort>(
    'searchReindexPort',
    ctx
      .asFunction(({ search, emFactory }: SearchCradle): SearchReindexPort =>
        createSearchReindexPort({
          emFactory,
          indexer: search.handle.indexer,
          subscriber: search.handle.subscriber,
          exclusive: (reason, work, options) => ctx.cradle<SearchCradle>().searchIndexSync.exclusive(reason, work, options),
        }),
      )
      .singleton(),
  );

  /**
   * The index-maintenance subscriptions (issue #107).
   *
   * They were seven bare `eventBus.on` calls inside `SearchEventSubscriber`, so
   * the Meilisearch documents kept being rewritten on every catalog write with
   * `search` switched off — the module's routes refused, its indexer did not.
   * `ctx.subscribe` wraps each in `subscribeForModule`, so the effective state
   * decides whether the handler runs at all.
   *
   * The subscriber is reached through the cradle inside each closure rather than
   * captured: registration resolves nothing, and reading the name per event is
   * what lets a decoration or a rebuilt module reach the live instance.
   */
  const subscriber = (): SearchModuleResult['handle']['subscriber'] =>
    ctx.cradle<SearchCradle>().search.handle.subscriber;
  const emitCategoryChangesCollected = (): void => {
    ctx.cradle<SearchCradle>().eventBus.emit(
      SEARCH_CATEGORY_CHANGES_COLLECTED_EVENT as never,
      { eventId: randomUUID(), occurredAt: new Date().toISOString() } as never,
    );
  };

  ctx.subscribe('product.created.v1', async (payload) => {
    const { productId } = payload as { productId: string };
    await subscriber().onProductUpserted(productId, 'product.created.v1');
  });
  // Spec 216 (FR-047) — an update of SEO values only is skipped: no index document holds one.
  ctx.subscribe('product.updated.v1', async (payload) => {
    await subscriber().onProductUpdated(payload as { productId: string; changedFields?: readonly string[] });
  });
  ctx.subscribe('product.archived.v1', async (payload) => {
    const { productId } = payload as { productId: string };
    await subscriber().onProductRemoved(productId, 'product.archived.v1');
  });
  ctx.subscribe('product.deleted.v1', async (payload) => {
    const { productId } = payload as { productId: string };
    await subscriber().onProductRemoved(productId, 'product.deleted.v1');
  });
  // Issue #240 — a product's channels decide which indexes hold it, so
  // this is what indexes a created product: `catalog` binds it to its channels in the create's own
  // transaction, and each binding is announced once that commits. Spec 202
  // (R-22) — like every per-product handler here it marks and returns: a rule
  // admitting 34 288 products no longer waits on Meilisearch per event.
  //
  // Issue #2680 — a category's change is collected, not handled at once: a bulk import or an
  // assignment of many categories announces one per category, one after another, and the writer
  // waits. The first one collected queues {@link SEARCH_CATEGORY_CHANGES_COLLECTED_EVENT}; all of a
  // commit's events are queued before the first is dispatched and one emitted meanwhile is queued
  // behind them, so that signal finds the whole commit collected and each channel is re-projected
  // once. It stays inside the commit's own dispatch.
  ctx.subscribe('sales_channels.membership_changed', async (payload) => {
    const change = payload as { channelId: string; entityType: string; entityId: string; op: 'add' | 'remove' };
    if (change.entityType === 'category') {
      if (subscriber().collectCategoryMembershipChange(change)) emitCategoryChangesCollected();
      return;
    }
    await subscriber().onSalesChannelMembershipChanged(change);
  });
  ctx.subscribe(SEARCH_CATEGORY_CHANGES_COLLECTED_EVENT as never, async () => {
    await subscriber().handleCollectedCategoryChanges();
  });
  // Issue #3312 — collected too: a categories import announces one per category it changed. One
  // signal per event, so that one lost to a switch-off leaves no change waiting.
  ctx.subscribe('category.updated.v1', (payload) => {
    if (subscriber().collectCategoryUpdate(payload)) emitCategoryChangesCollected();
  });
  // Issue #1971 — a deleted category's slug leaves its products' documents.
  ctx.subscribe('category.deleted.v1', async (payload) => {
    await subscriber().onCategoryDeletedEvent(payload);
  });
  ctx.subscribe('attribute.updated.v1', async () => {
    await subscriber().onAttributeUpdated();
  });

  /**
   * The LLM reactor (feature 006 / T027).
   *
   * It re-reads `search.llm.enabled` through the settings service, and gets the
   * value that was just written: the settings write seam drops the cache and
   * awaits the drop before it emits (issue #45). Until then this rested on the
   * kernel's invalidator being registered ahead of this handler.
   */
  ctx.subscribe('settings.value_changed', async (payload) => {
    await subscriber().onSettingChanged(payload as SettingChangedPayload);
  });

  ctx.routes(async (app) => {
    await ctx.cradle<SearchCradle>().search.plugin(app);
  });

  /**
   * Spec 202 (research R-22) — the `search.index_sync` drain, built where this
   * process runs `search`'s workers and the composition offers a queue
   * connection, and attached with `ctx.worker` so it stops with the module
   * (Principle XVII): while `search` is off nothing is marked (the
   * subscriptions above are gated), the worker pauses, and what is already
   * pending drains on re-enable. The announcement is dispatched from the
   * worker process, outside any event scope, so it reaches subscribers at once.
   */
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<SearchCradle>();
    app.addHook('onClose', () => cradle.searchIndexSync.close());
    await startSearchIndexSyncWorker({
      runWorkers: cradle.searchRunWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      sync: syncProducts,
      // Spec 202 (re-review W5) — an attribute's settings rewrite deferred while the lease was busy.
      refreshSettings: (guard) => cradle.search.handle.indexer.refreshAttributeSettings(cradle.emFactory(), guard),
      emit: (event) => cradle.eventBus.emit(SEARCH_INDEX_PRODUCTS_SYNCED_EVENT, event),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => app.addHook('onClose', close),
    });
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  SearchPhraseRecord,
];
