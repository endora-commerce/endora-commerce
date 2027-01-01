import { randomUUID } from 'node:crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  SEO_META_CHANGED_EVENT,
  SEO_PAGE_DIRECTIVES_CHANGED_EVENT,
  URL_REDIRECTS_MAP_COMPILED_EVENT,
  URL_REDIRECTS_RULES_CHANGED_EVENT,
  type AdminUserReadPort,
  type CatalogCategoryReadPort,
  type CatalogProductAvailabilityPort,
  type CatalogProductReadPort,
  type CatalogProductUrlKeyReadPort,
  type CmsPageReadPort,
  type SeoMetaOverrideCommandPort,
  type SeoMetaOverrideReadPort,
  type SeoProductMetaPort,
  type SeoProductMetaWritePort,
  type SettingWriteValidatorRegistryPort,
  type SitemapChange,
  type UrlRedirectMapPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { effectiveState, lazyPort } from '@endora-commerce/platform/kernel';
import type { RequireAdminAnyFactory, RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort, SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { EventBus } from '@endora-commerce/platform/events';
import { MetaTagResolverService } from './services/meta-tag-resolver.service.js';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import { SitemapBuildService } from './services/sitemap-build.service.js';
import { createSitemapChannelTriggers, watchSitemapPresence } from './services/sitemap-channel-triggers.js';
import { SitemapChannels, type SitemapChannelSettings } from './services/sitemap-channels.js';
import { createRedisSitemapMarkStore, createSitemapChangeNotifier } from './services/sitemap-dirty.js';
import { createRedisSitemapLeaseStore } from './services/sitemap-lease.js';
import { SitemapPipeline } from './services/sitemap-pipeline.js';
import { createSitemapIndexability, sitemapDirectivesChangedHandler } from './services/sitemap-indexability.js';
import { SitemapServeService } from './services/sitemap-serve.service.js';
import { SitemapWork } from './services/sitemap-work.js';
import { createSitemapQueue, createSitemapWake, startSitemapWorker, type SitemapJobData } from './workers/sitemap-worker.js';
import {
  StorefrontAddressService,
  type StorefrontAddressSettingsPort,
} from './services/storefront-address.service.js';
import {
  CrawlerFilePreviewService,
  createCrawlerFilePreviewStore,
  type CrawlerFilePreviewSettingsPort,
} from './services/crawler-file-preview.service.js';
import { registerSeoRoutes, type SeoRouteSettingsPort } from './routes.js';
import { createCrawlerTextValidator } from './services/crawler-text-validator.js';
import { SeoMetaOverride } from './entities/seo-meta-override.entity.js';
import { SeoMetaImport } from './entities/seo-meta-import.entity.js';
import { SeoMetaImportItem } from './entities/seo-meta-import-item.entity.js';
import { seoMetaPagesAnnouncer, seoPageDirectivesAnnouncer } from './commands/seo-meta-import.commands.js';
import { createAdminNameReader } from './services/admin-names.js';
import { SeoMetaImportService } from './services/seo-meta-import.service.js';
import { SitemapChannelHostCheck } from './entities/sitemap-channel-host-check.entity.js';
import { SitemapChannelState } from './entities/sitemap-channel-state.entity.js';
import { SitemapFile } from './entities/sitemap-file.entity.js';
import { SitemapSourceRegistry } from './services/sitemap-source-registry.js';
import { createSitemapRedirectFilter } from './services/sitemap-redirect-filter.js';
import { createSeoProductMetaWritePort } from './services/product-meta-write.js';
import { createSeoMetaOverrideReadPort } from './services/seo-meta-override-read.js';
import type { SeoPageExistenceLookup } from './services/seo-file-columns.js';
import { seoPageExistenceLookup } from './services/seo-page-existence.js';
import { seoMetaChangedHandler, seoPageDirectivesChangedHandler } from './services/storefront-revalidation.js';
import {
  CategoryTargetChanges,
  DIRECTIVE_TARGET_CHANGE_EVENTS,
  directiveTargetChangedHandler,
  SEO_CATEGORY_CHANGES_COLLECTED_EVENT,
  type DirectiveTargetChangeDeps,
} from './services/directive-target-changes.js';
import { PageDirectiveResolver } from './services/page-directive-resolver.service.js';

/**
 * `seo` — the sitemap that only read its setting in production (feature 072,
 * wave 2, T117).
 *
 * The sitemap resolves a channel's base URL in three steps:
 * the per-channel `sales_channels.storefront_url` setting, then
 * `STOREFRONT_BASE_URL`, then a fallback. The settings port that makes the
 * first step possible was an optional constructor argument, `composition.ts`
 * passed one and `test-server.ts` did not — so under the harness that step has
 * never existed and every sitemap URL has come from env or fallback.
 *
 * That is the `cms` shape again, in its quieter form: not an endpoint that
 * 500s, but a resolution step that silently is not there, producing a
 * plausible answer from the next rung down. Resolving `settingsReadPort` here
 * gives both compositions the same three steps.
 *
 * `sitemapOptions` stays a contribution point rather than becoming env-derived.
 * It is genuinely composition-specific — the harness pins `staleAfterMs: 0` so
 * every read refreshes first and a fixed `baseUrl` so an assertion has
 * something stable to match — and a module should not have to know which of its
 * callers is a test.
 *
 * SEO overrides are admin writes, and since feature 163 they run as Commands on
 * the container's `commandBus` — one audit entry per request with the full row
 * before and after — rather than through a hand-held audit sink.
 */

export interface SitemapOptions {
  /** The last rung of a channel's storefront address. A sitemap is never advertised at it. */
  readonly baseUrl?: string;
  /** Without a queue: how old a served sitemap may be before the next request refreshes it. */
  readonly staleAfterMs?: number;
  /** Addresses a file aims at; a test sets it low to see several files. */
  readonly targetUrls?: number;
}

export interface SeoCradle {
  readonly emFactory: () => EntityManager;
  /** Every SEO override write is a Command (feature 163, analyze C1). */
  readonly commandBus: CommandBus;
  readonly eventBus: EventBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireAdminAny: RequireAdminAnyFactory;
  readonly settingsReadPort: StorefrontAddressSettingsPort;
  /** Composition-specific sitemap tuning; `{}` in production. */
  readonly sitemapOptions: SitemapOptions;
  /** The host's queue connection; `undefined` where the composition has no queue. */
  readonly moduleQueueRedis: Redis | undefined;
  /** The same connection, for the sitemap builder alone: a test gives it a queue and no other module. */
  readonly seoSitemapRedis: Redis | undefined;
  readonly seoMetaResolver: MetaTagResolverService;
  readonly seoSitemapChannels: SitemapChannels;
  readonly seoSitemapBuild: SitemapBuildService;
  /** Where a build request wakes a worker; `undefined` without a queue. */
  readonly seoSitemapQueue: Queue<SitemapJobData> | undefined;
  readonly seoSitemapWork: SitemapWork;
  readonly seoSitemapWake: () => void;
  readonly seoSitemapNotify: (type: string, change: SitemapChange) => void;
  readonly seoSitemapPresence: ReturnType<typeof watchSitemapPresence>;
  readonly seoSitemapServe: SitemapServeService;
  /** The sources modules contributed: the only place sitemap types come from (spec 217, FR-081). */
  readonly seoSitemapSourceRegistry: SitemapSourceRegistry;
  /** Where a channel's storefront is, and which rung said so. */
  readonly seoStorefrontAddress: StorefrontAddressService;
  readonly seoCrawlerFilePreview: CrawlerFilePreviewService;
  /** Posts cache tags at the storefront's revalidate endpoint; see its registration. */
  readonly seoStorefrontRevalidator: StorefrontRevalidator;
  /** The SEO metadata sheet: its import, and the list and undo of its imports (spec 216). */
  readonly seoMetaImports: SeoMetaImportService;
  /** `specs/220-page-robots-canonical/` — a page's robots directive and canonical override state per channel and language. */
  readonly seoPageDirectives: PageDirectiveResolver;
}

/** The one setting the page directives read: which CMS page a channel shows at `/`. */
const HOMEPAGE_CMS_PAGE_SETTING_CODE = 'homepage_cms_page_slug';

interface HomePageSettingsPort {
  getMany(codes: string[], salesChannelId: string | null): Promise<Map<string, { ok: boolean; value?: unknown }>>;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    sitemapOptions: ctx.asFunction((): SitemapOptions => ({})).singleton(),

    seoMetaResolver: ctx
      .asFunction(
        ({ emFactory, commandBus }: SeoCradle) =>
          new MetaTagResolverService(
            emFactory,
            commandBus,
            // Feature 075, Phase C. Never captured: the proxies resolve per
            // call, so a switched-off owner answers 503 `MODULE_DISABLED` at
            // the call rather than through a gate frozen at composition time.
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
            lazyPort<CmsPageReadPort>(ctx, 'cmsPageReadPort'),
            // Feature 163 — a channel-scoped override needs the product in the channel (FR-014).
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            // Feature 174 — the derived metadata at (C, L) from the product's effective texts.
            lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
            // PR #2710 review — the storefront read asks a page's owner is present before its port.
            (moduleId) => effectiveState.isPresent(moduleId),
            // Spec 220 — the directive change is announced from inside the override Commands, so
            // the bus holds it until the write commits; resolved per call, never captured.
            {
              announce: (event) => ctx.cradle<SeoCradle>().eventBus.emit(SEO_PAGE_DIRECTIVES_CHANGED_EVENT, event as never),
              resolver: {
                statusWhereServed: (page, channel, languages) => ctx.cradle<SeoCradle>().seoPageDirectives.statusWhereServed(page, channel, languages),
              },
              activeChannels: async () =>
                (await ctx.cradle<SeoCradle>().seoSitemapChannels.listActive()).map((channel) => ({
                  id: channel.id,
                  code: channel.code,
                  languages: channel.languages,
                  defaultLanguage: channel.defaultLanguage,
                  prefixDefaultLanguage: channel.prefixDefaultLanguage,
                })),
            },
          ),
      )
      .singleton(),

    // Spec 220 (`contracts/page-head-resolution.md` §4) — every owner port resolved per call, and
    // the CMS and URL redirect ports only once their module's presence has been asked.
    seoPageDirectives: ctx
      .asFunction(({ emFactory }: SeoCradle) => {
        const productRead = lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort');
        const productKeys = lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort');
        const productAvailability = lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort');
        const settings = lazyPort<HomePageSettingsPort>(ctx, 'settingsReadPort');
        return new PageDirectiveResolver({
          // The rows that hold a directive, through the `entity_id` index: a sitemap part with none
          // costs this one query (`contracts/sitemap-indexability.md` §2).
          rows: (entityType, entityIds) =>
            entityIds.length === 0
              ? Promise.resolve([])
              : emFactory().find(SeoMetaOverride, {
                  entityType,
                  entityId: { $in: [...entityIds] },
                  $or: [{ robots: { $ne: null } }, { canonicalKind: { $ne: null } }],
                }),
          products: {
            findByIds: (ids, options) => productRead.findByIds(ids, options),
            effectiveKeys: (ids, channelId) => productKeys.effectiveKeys(ids, channelId),
            describeChannelAvailability: (ids, channelId) => productAvailability.describeChannelAvailability(ids, channelId),
          },
          categories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
          cmsPages: () => lazyPort<CmsPageReadPort>(ctx, 'cmsPageReadPort'),
          // `''` where no page is chosen or the setting cannot be read, as `cms`' sitemap source answers.
          homePageSlug: async (channelId) => {
            const stored = (await settings.getMany([HOMEPAGE_CMS_PAGE_SETTING_CODE], channelId)).get(HOMEPAGE_CMS_PAGE_SETTING_CODE);
            return stored?.ok === true && typeof stored.value === 'string' ? stored.value : '';
          },
          redirects: () => lazyPort<UrlRedirectMapPort>(ctx, 'urlRedirectMapPort'),
          isPresent: (moduleId) => effectiveState.isPresent(moduleId),
          // Spec 220 PR-1p (§4 step 3.2) — the page address lookup asks the sources of present modules.
          pathSources: () => ctx.cradle<SeoCradle>().seoSitemapSourceRegistry.present(),
        });
      })
      .singleton(),

    // One resolution of a channel's storefront address, for the sitemap that
    // stamps URLs with it and the preview that asks the storefront at it. The
    // last rung is the composition's: the harness pins it through
    // `sitemapOptions.baseUrl`, as it did when this lived in the sitemap service.
    seoStorefrontAddress: ctx
      .asFunction(
        ({ sitemapOptions }: SeoCradle) =>
          new StorefrontAddressService(
            lazyPort<StorefrontAddressSettingsPort>(ctx, 'settingsReadPort'),
            { fallbackUrl: sitemapOptions.baseUrl },
          ),
      )
      .singleton(),

    // The preview of a channel's crawler file
    // (`specs/144-seo-search-engine-robots/contracts/admin-surfaces.md` §3).
    // No `fetchFn` is passed: the service reads the platform's `fetch` at each
    // call, and every bound on the request is a constant in its own file.
    seoCrawlerFilePreview: ctx
      .asFunction(
        ({ emFactory, seoStorefrontAddress }: SeoCradle) =>
          new CrawlerFilePreviewService(
            lazyPort<CrawlerFilePreviewSettingsPort>(ctx, 'settingsReadPort'),
            createCrawlerFilePreviewStore(emFactory),
            seoStorefrontAddress,
          ),
      )
      .singleton(),

    // Plain `register`, never gated: a contributor's boot hook pushes here whatever this module's
    // state is, and each contributor's presence is answered at enumeration.
    seoSitemapSourceRegistry: ctx
      .asFunction(
        () =>
          new SitemapSourceRegistry({
            isPresent: (moduleId) => effectiveState.isPresent(moduleId),
            onChange: (type, change) => ctx.cradle<SeoCradle>().seoSitemapNotify(type, change),
            onContributor: (moduleId) => ctx.cradle<SeoCradle>().seoSitemapPresence.observe(moduleId),
            log: ctx.log,
          }),
      )
      .singleton(),

    seoSitemapChannels: ctx
      .asFunction(
        ({ emFactory, seoStorefrontAddress }: SeoCradle) =>
          new SitemapChannels({
            emFactory,
            address: seoStorefrontAddress,
            settings: lazyPort<SitemapChannelSettings>(ctx, 'settingsReadPort'),
            log: ctx.log,
          }),
      )
      .singleton(),

    seoSitemapBuild: ctx
      .asFunction(
        ({ emFactory, seoSitemapSourceRegistry, sitemapOptions, seoPageDirectives }: SeoCradle) =>
          new SitemapBuildService({
            emFactory,
            registry: seoSitemapSourceRegistry,
            pipeline: new SitemapPipeline({
              // Spec 213 (FR-038, research R-11) — `degrades-without`: presence is asked first and
              // the port, resolved per call, only when URL redirects is present. Absent, nothing
              // redirects, so every address is listed.
              redirectFilter: createSitemapRedirectFilter({
                isPresent: () => effectiveState.isPresent('url_redirects'),
                redirects: lazyPort<UrlRedirectMapPort>(ctx, 'urlRedirectMapPort'),
              }),
              // Spec 220 PR-5 — step 4: the language versions a page's directives exclude are not
              // listed, nor named as alternates. The resolver asks a module's presence before it
              // resolves that module's port (`cms`, `url_redirects`), as the redirect filter does.
              indexability: createSitemapIndexability(seoPageDirectives),
              log: ctx.log,
            }),
            presenceOf: (moduleId) => {
              if (effectiveState.isPresent(moduleId)) return 'present';
              return effectiveState.presence(moduleId)?.platformAvailable === true ? 'off' : 'absent';
            },
            ...(sitemapOptions.targetUrls === undefined ? {} : { targetUrls: sitemapOptions.targetUrls }),
            log: ctx.log,
          }),
      )
      .singleton(),

    seoSitemapRedis: ctx.asFunction(({ moduleQueueRedis }: SeoCradle) => moduleQueueRedis).singleton(),

    seoSitemapQueue: ctx
      .asFunction(({ seoSitemapRedis }: SeoCradle) => (seoSitemapRedis ? createSitemapQueue(seoSitemapRedis) : undefined))
      .singleton(),

    seoSitemapWork: ctx
      .asFunction(
        ({ emFactory, seoSitemapChannels, seoSitemapBuild, seoSitemapWake, seoSitemapRedis, sitemapOptions }: SeoCradle) =>
          new SitemapWork({
            emFactory,
            channels: seoSitemapChannels,
            build: seoSitemapBuild,
            lease: seoSitemapRedis ? createRedisSitemapLeaseStore(seoSitemapRedis) : null,
            marks: seoSitemapRedis ? createRedisSitemapMarkStore(seoSitemapRedis) : null,
            staleAfterMs: sitemapOptions.staleAfterMs,
            wake: seoSitemapWake,
            log: ctx.log,
          }),
      )
      .singleton(),

    seoSitemapWake: ctx
      .asFunction(({ seoSitemapQueue }: SeoCradle) =>
        seoSitemapQueue
          ? createSitemapWake({ add: (name, data, options) => seoSitemapQueue.add(name, data, options), log: ctx.log })
          : () => undefined,
      )
      .singleton(),

    // Spec 217 (research R-4) — what every source's `notify` reaches.
    seoSitemapNotify: ctx
      .asFunction(({ seoSitemapRedis, seoSitemapChannels, seoSitemapWake }: SeoCradle) =>
        createSitemapChangeNotifier({
          isPresent: () => effectiveState.isPresent('seo'),
          marks: seoSitemapRedis ? createRedisSitemapMarkStore(seoSitemapRedis) : null,
          activeChannelIds: async () => (await seoSitemapChannels.listActive()).map((channel) => channel.id),
          markStale: (ids) => ctx.cradle<SeoCradle>().seoSitemapWork.markStale(ids),
          wake: seoSitemapWake,
          log: ctx.log,
        }),
      )
      .singleton(),

    // Resolves what it needs per call: the registry observes through it while it is being built.
    seoSitemapPresence: ctx
      .asFunction(() =>
        watchSitemapPresence({
          isPresent: (moduleId) => effectiveState.isPresent(moduleId),
          onPresenceInstalled: (listener) => effectiveState.onPresenceInstalled(listener),
          contributorModuleIds: () => ctx.cradle<SeoCradle>().seoSitemapSourceRegistry.contributorModuleIds(),
          typesOf: (moduleId) => ctx.cradle<SeoCradle>().seoSitemapSourceRegistry.registeredTypesOf(moduleId),
          notify: (type, change) => ctx.cradle<SeoCradle>().seoSitemapNotify(type, change),
          work: () => ctx.cradle<SeoCradle>().seoSitemapWork,
          log: ctx.log,
        }),
      )
      .singleton(),

    seoSitemapServe: ctx
      .asFunction(
        ({ emFactory, seoSitemapChannels, seoSitemapBuild, seoSitemapWork }: SeoCradle) =>
          new SitemapServeService({
            emFactory,
            channels: seoSitemapChannels,
            build: seoSitemapBuild,
            work: seoSitemapWork,
            isPresent: (moduleId) => effectiveState.isPresent(moduleId),
            log: ctx.log,
          }),
      )
      .singleton(),

    // Issue #2688 — drops the storefront's cached read of a category's or CMS page's overrides
    // (`SEO_META_STOREFRONT_CACHE_TAGS`) when they change. A no-op unless `STOREFRONT_BASE_URL`
    // and `REVALIDATE_SECRET` are configured, and best-effort when they are: an unreachable
    // storefront is logged and never fails the save. Registered here, like `cms`' and `forms`'
    // own, because the subscription that drives it belongs in this file.
    seoStorefrontRevalidator: ctx
      .asFunction(
        () =>
          new StorefrontRevalidator({
            baseUrl: process.env['STOREFRONT_BASE_URL'],
            secret: process.env['REVALIDATE_SECRET'],
          }),
      )
      .singleton(),

    // Spec 216 — the SEO metadata sheet. Every import and undo hands its changes to the announcers
    // once, after its writes: the pages, and those whose robots directive or canonical page changed.
    seoMetaImports: ctx
      .asFunction(
        ({ emFactory, commandBus, eventBus }: SeoCradle) =>
          new SeoMetaImportService({
            emFactory,
            commandBus,
            categories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
            pages: lazyPort<CmsPageReadPort>(ctx, 'cmsPageReadPort'),
            channels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
            lookup: pageExistenceLookup(ctx),
            announcers: [
              seoMetaPagesAnnouncer((eventName, payload) => eventBus.emit(eventName, payload)),
              seoPageDirectivesAnnouncer((eventName, payload) => eventBus.emit(eventName, payload)),
            ],
            cmsPresent: () => effectiveState.isPresent('cms'),
            // `degrades-without` (`manifest.ts`): presence is asked per call, before the port.
            adminNames: createAdminNameReader({
              isPresent: () => effectiveState.isPresent('admin_users'),
              admins: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            }),
          }),
      )
      .singleton(),
  });

  /**
   * Feature 163 (R13) — product metadata per sales channel × language, for the
   * product page `catalog` builds. `catalog` declares this edge `degrades-without`
   * and probes `seo`'s presence before resolving it, so with `seo` off the page
   * shows its derived metadata.
   */
  ctx.di.providePort<SeoProductMetaPort>(
    'seoProductMetaPort',
    ctx
      .asFunction(({ seoMetaResolver }: SeoCradle): SeoProductMetaPort => ({
        resolveForProduct: (input) => seoMetaResolver.resolveForProduct(input),
        readScoped: (productId, scope) => seoMetaResolver.readScoped(productId, scope),
        readDirectivesScoped: (productId, scope) => seoMetaResolver.readDirectivesScoped(productId, scope),
        listScopesForProduct: (productId) => seoMetaResolver.listScopesForProduct(productId),
      }))
      .singleton(),
  );

  /**
   * Feature 174 (FR-091, `contracts/seo-ports.md` §2) — product metadata written on the caller's
   * EntityManager, for `catalog`'s save Command and its duplicate: no audit entry of its own, the
   * Command that called it records the save (one audit path, Constitution XIII). `catalog`
   * declares the edge `refuses-without` and resolves it inside the Command only when the save
   * changes SEO.
   */
  ctx.di.providePort<SeoProductMetaWritePort<EntityManager>>(
    'seoProductMetaWritePort',
    ctx
      .asFunction(
        (): SeoProductMetaWritePort<EntityManager> =>
          // Which pages exist, through their owners' read ports: asked by an import cell's check
          // (spec 216, `contracts/ports.md` §11.2) and by a save that names a canonical page (spec 220).
          createSeoProductMetaWritePort({ lookup: pageExistenceLookup(ctx) }),
      )
      .singleton(),
  );

  /**
   * Spec 216 (`contracts/ports.md` §1) — the stored product overrides, own values only, paged, for
   * `catalog`'s products export. `catalog` declares the edge `degrades-without` and probes `seo`'s
   * presence before resolving it, so with `seo` off the export carries no SEO column.
   */
  ctx.di.providePort<SeoMetaOverrideReadPort>(
    'seoMetaOverrideReadPort',
    ctx
      .asFunction(
        ({ emFactory }: SeoCradle): SeoMetaOverrideReadPort =>
          createSeoMetaOverrideReadPort(emFactory, {
            categories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
            pages: lazyPort<CmsPageReadPort>(ctx, 'cmsPageReadPort'),
          }),
      )
      .singleton(),
  );

  /**
   * Spec 216 — the aggregate write port of the category and CMS-page overrides, for the
   * import/export centre's SEO metadata sheet.
   */
  ctx.di.providePort<SeoMetaOverrideCommandPort>(
    'seoMetaOverrideCommandPort',
    ctx
      .asFunction(({ seoMetaImports }: SeoCradle): SeoMetaOverrideCommandPort => ({
        importOverrides: (rows, options) => seoMetaImports.importOverrides(rows, options),
      }))
      .singleton(),
  );

  /**
   * Issue #2688 — a category's or CMS page's overrides changed: drop the storefront's cached read
   * of each. `SEO_META_CHANGED_EVENT` is the one signal for it — the editor's override Commands
   * emit it on commit, and any other writer of those rows (a bulk import, its undo) announces
   * through the same event. The handler hands its requests back to the bus, so a write that
   * dispatches in a bus scope answers once the storefront has been told; the revalidator never
   * throws and gives up after its timeout. `ctx.subscribe` stops it with the module.
   */
  ctx.subscribe(
    SEO_META_CHANGED_EVENT,
    seoMetaChangedHandler(() => ctx.cradle<SeoCradle>().seoStorefrontRevalidator),
  );

  /**
   * Spec 220 (FR-030) — a page's robots directive or canonical override changed: drop the
   * storefront's cached directives of the page and of every page naming it. The override Commands
   * emit it inside their scope, so it is dispatched once the write has committed.
   */
  ctx.subscribe(
    SEO_PAGE_DIRECTIVES_CHANGED_EVENT,
    seoPageDirectivesChangedHandler(() => ctx.cradle<SeoCradle>().seoStorefrontRevalidator),
  );

  /**
   * Spec 220 PR-5 (FR-021, `contracts/sitemap-indexability.md` §3) — the same change marks the pages
   * it names at every present sitemap source of their type, as the source's own `notify` would: the
   * parts holding them are rendered again at the next pass, within spec 217's entity bound.
   */
  ctx.subscribe(
    SEO_PAGE_DIRECTIVES_CHANGED_EVENT,
    sitemapDirectivesChangedHandler({
      sources: () => ctx.cradle<SeoCradle>().seoSitemapSourceRegistry.present(),
      notify: (type, change) => ctx.cradle<SeoCradle>().seoSitemapNotify(type, change),
    }),
  );

  /**
   * Spec 220 PR-1p — a canonical target changed at its owner (address, availability, deletion): drop
   * the storefront's cached directives of every page naming it by identity, found through the reverse
   * lookup on the target index. The events are the owners' own; with an owner off none arrives. A
   * product event naming `seo` is announced as the product's own directive change instead.
   */
  const targetChangeDeps: DirectiveTargetChangeDeps = {
    namers: (entityType, ids) =>
      ctx
        .cradle<SeoCradle>()
        .emFactory()
        .find(
          SeoMetaOverride,
          { canonicalKind: 'entity', canonicalEntityType: entityType, ...(ids === '*' ? {} : { canonicalEntityId: { $in: [...ids] } }) },
          { fields: ['entityType', 'entityId'] },
        ),
    revalidator: () => ctx.cradle<SeoCradle>().seoStorefrontRevalidator,
    announce: (event) => ctx.cradle<SeoCradle>().eventBus.emit(SEO_PAGE_DIRECTIVES_CHANGED_EVENT, event as never),
  };
  // Issue #3312 — a categories import announces one event per category it changed: collected, and
  // answered once per commit. One signal per event, so that one lost to a switch-off leaves none waiting.
  const categoryTargetChanges = new CategoryTargetChanges();
  for (const [event, entityType] of Object.entries(DIRECTIVE_TARGET_CHANGE_EVENTS)) {
    if (entityType !== 'category') {
      ctx.subscribe(event, directiveTargetChangedHandler(event, targetChangeDeps));
      continue;
    }
    ctx.subscribe(event, (payload) => {
      categoryTargetChanges.collect(payload);
      ctx.cradle<SeoCradle>().eventBus.emit(SEO_CATEGORY_CHANGES_COLLECTED_EVENT, { eventId: randomUUID(), occurredAt: new Date().toISOString() });
    });
  }
  ctx.subscribe(SEO_CATEGORY_CHANGES_COLLECTED_EVENT, () => categoryTargetChanges.drop(targetChangeDeps));

  ctx.routes(async (app) => {
    const { seoMetaResolver, seoSitemapServe, seoCrawlerFilePreview, seoStorefrontRevalidator, seoPageDirectives, seoMetaImports, requireAdmin, requireAdminAny } =
      ctx.cradle<SeoCradle>();
    // The route registrar is where `app.log` exists, so the revalidator picks it up here.
    seoStorefrontRevalidator.setLogger(app.log);
    await registerSeoRoutes(app, {
      metaResolver: seoMetaResolver,
      sitemap: seoSitemapServe,
      crawlerFilePreview: seoCrawlerFilePreview,
      metaImports: seoMetaImports,
      requireAdmin,
      requireAdminAny,
      // Resolved per call, like the sitemap's own read of the same port.
      settings: lazyPort<SeoRouteSettingsPort>(ctx, 'settingsReadPort'),
      pageDirectives: seoPageDirectives,
    });
  });

  /**
   * Spec 217 (research R-4) — what changes a channel's whole sitemap. A page's own changes are
   * reported by the source that lists it, so no contributor's event is named here.
   */
  const triggers = createSitemapChannelTriggers({ work: () => ctx.cradle<SeoCradle>().seoSitemapWork, log: ctx.log });
  ctx.subscribe('sales_channels.identity_changed', triggers.channelChanged);
  ctx.subscribe('sales_channels.lifecycle_changed', triggers.channelChanged);
  ctx.subscribe('settings.value_changed', triggers.settingChanged);
  ctx.subscribe(URL_REDIRECTS_RULES_CHANGED_EVENT, triggers.redirectRulesChanged);
  ctx.subscribe(URL_REDIRECTS_MAP_COMPILED_EVENT, triggers.redirectMapCompiled);

  /**
   * Spec 217 (research R-4) — a module switched on or off. Ungated on purpose, in every process: it
   * is what remembers that this module was off, and asks for nothing while it is.
   */
  ctx.routes((app) => {
    const { seoSitemapPresence } = ctx.cradle<SeoCradle>();
    app.addHook('onClose', async () => seoSitemapPresence.stop());
  });

  /**
   * Spec 217 (research R-3) — the sitemap builder, where this process runs workers and the
   * composition offers a queue connection; attached with `ctx.worker`, so it stops with the module
   * and builds what was asked for meanwhile once it is back (Principle XVII).
   */
  ctx.routes(async (app) => {
    const { seoSitemapRedis, seoSitemapQueue, seoSitemapWork } = ctx.cradle<SeoCradle>();
    if (seoSitemapRedis === undefined || seoSitemapQueue === undefined) return;
    app.addHook('onClose', () => seoSitemapQueue.close());
    await startSitemapWorker({
      runWorkers: process.env['BACKEND_ROLE'] !== 'api',
      redis: seoSitemapRedis,
      queue: seoSitemapQueue,
      work: seoSitemapWork,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
    });
  });

  /**
   * The size limit on the crawler texts (`specs/144-seo-search-engine-robots/`,
   * FR-006) — a **contribution** to the `settings` module's write-validator
   * registry, and nothing else.
   *
   * Deliberately without a presence probe. The registry filters by contributor
   * when a write asks it which validators answer for a code, so a validator
   * registered while `seo` is off is simply not enumerated — and one that was
   * *not* registered because a probe returned early would stay missing after
   * an operator switched `seo` back on, until the next restart: the texts
   * would be editable again with no limit on them.
   *
   * It has no entry in `BOOT_HOOKS_WITHOUT_PRESENCE`, and owes none. That
   * ledger records hooks that do **work** while their module is off and says
   * why each is right to; this one contributes an inert descriptor, awaits
   * nothing and touches no store, so `check:entry-presence` does not count it
   * among the entry points that have to decide presence.
   */
  ctx.onBoot(() => {
    const validators = lazyPort<SettingWriteValidatorRegistryPort>(
      ctx,
      'settingWriteValidatorRegistry',
    );
    validators.register(createCrawlerTextValidator());
  });
}

/**
 * Spec 216 (FR-062) — the SEO import files' page-existence lookup over the owners' read ports, each
 * resolved per call. A switched-off owner is probed first and answers "none exists" rather than
 * reaching its port's 503, and every read names at most 1 000 ids (`seo-page-existence.ts`). Live
 * rows only: a deleted product or category is not a page an override may name.
 */
function pageExistenceLookup(ctx: ModuleContext): SeoPageExistenceLookup {
  return seoPageExistenceLookup({
    isPresent: (moduleId) => effectiveState.isPresent(moduleId),
    products: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
    categories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
    pages: lazyPort<CmsPageReadPort>(ctx, 'cmsPageReadPort'),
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
  SeoMetaImport,
  SeoMetaImportItem,
  SeoMetaOverride,
  SitemapChannelState,
  SitemapChannelHostCheck,
  SitemapFile,
];
