import type { EntityManager } from '@mikro-orm/postgresql';
import {
  SEO_META_CHANGED_EVENT,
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
  type UrlRedirectMapPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { effectiveState, lazyPort } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort, SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { EventBus } from '@endora-commerce/platform/events';
import { MetaTagResolverService } from './services/meta-tag-resolver.service.js';
import {
  SitemapGeneratorService,
  type SitemapGeneratorOptions,
} from './services/sitemap-generator.service.js';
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
import { SitemapCache } from './entities/sitemap-cache.entity.js';
import { SeoMetaImport } from './entities/seo-meta-import.entity.js';
import { SeoMetaImportItem } from './entities/seo-meta-import-item.entity.js';
import { seoMetaPagesAnnouncer } from './commands/seo-meta-import.commands.js';
import { createAdminNameReader } from './services/admin-names.js';
import { SeoMetaImportService } from './services/seo-meta-import.service.js';
import { marksSitemapStale } from './services/sitemap-staleness.js';
import { createSitemapRedirectFilter } from './services/sitemap-redirect-filter.js';
import { createSeoProductMetaWritePort } from './services/product-meta-write.js';
import { createSeoMetaOverrideReadPort } from './services/seo-meta-override-read.js';
import type { SeoPageExistenceLookup } from './services/seo-file-columns.js';
import { seoPageExistenceLookup } from './services/seo-page-existence.js';
import { seoMetaChangedHandler } from './services/storefront-revalidation.js';

/**
 * `seo` — the sitemap that only read its setting in production (feature 072,
 * wave 2, T117).
 *
 * `SitemapGeneratorService` resolves a channel's base URL in three steps:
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
 * regeneration is deterministic and a fixed `baseUrl` so an assertion has
 * something stable to match — and a module should not have to know which of its
 * callers is a test.
 *
 * SEO overrides are admin writes, and since feature 163 they run as Commands on
 * the container's `commandBus` — one audit entry per request with the full row
 * before and after — rather than through a hand-held audit sink.
 */


export interface SeoCradle {
  readonly emFactory: () => EntityManager;
  /** Every SEO override write is a Command (feature 163, analyze C1). */
  readonly commandBus: CommandBus;
  readonly eventBus: EventBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly settingsReadPort: StorefrontAddressSettingsPort;
  /** Composition-specific sitemap tuning; `{}` in production. */
  readonly sitemapOptions: SitemapGeneratorOptions;
  readonly seoMetaResolver: MetaTagResolverService;
  readonly seoSitemapService: SitemapGeneratorService;
  /** Where a channel's storefront is, and which rung said so. */
  readonly seoStorefrontAddress: StorefrontAddressService;
  readonly seoCrawlerFilePreview: CrawlerFilePreviewService;
  /** Posts cache tags at the storefront's revalidate endpoint; see its registration. */
  readonly seoStorefrontRevalidator: StorefrontRevalidator;
  /** The SEO metadata sheet: its import, and the list and undo of its imports (spec 216). */
  readonly seoMetaImports: SeoMetaImportService;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    sitemapOptions: ctx.asFunction((): SitemapGeneratorOptions => ({})).singleton(),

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
          ),
      )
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

    seoSitemapService: ctx
      .asFunction(
        ({ emFactory, sitemapOptions, seoStorefrontAddress }: SeoCradle) =>
          new SitemapGeneratorService(
            emFactory,
            seoStorefrontAddress,
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
            lazyPort<CmsPageReadPort>(ctx, 'cmsPageReadPort'),
            // Feature 163 — what is available to a crawler, per channel language.
            lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
            // Feature 163 — each product's URL key per channel language.
            lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
            sitemapOptions,
            // Spec 213 (FR-038, research R-11) — `degrades-without`: presence is asked first and
            // the port, resolved per call, only when URL redirects is present. Absent, nothing
            // redirects, so every address is listed.
            createSitemapRedirectFilter({
              isPresent: () => effectiveState.isPresent('url_redirects'),
              redirects: lazyPort<UrlRedirectMapPort>(ctx, 'urlRedirectMapPort'),
            }),
          ),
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
    // once, after its writes; spec 220 adds one for the robots directives and canonical addresses.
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
            announcers: [seoMetaPagesAnnouncer((eventName, payload) => eventBus.emit(eventName, payload))],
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
          // Spec 216 (FR-062, `contracts/ports.md` §11.2) — `checkCells`' stored-data lookup: which
          // pages exist, one owner read per page type per batch. None of 216's columns asks it; a
          // later column's check (spec 220's canonical target) does, through its binding's `needs`.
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
   * Feature 163 (security review, carry 4) — a sitemap lists what an anonymous
   * crawler may open now, so a change to that answer marks the cached documents
   * stale: the scoped status, the publication window (the catalogue's window
   * sweep emits `publicationWindow` for every bound it crosses), the audience and
   * the URL keys, and the global status, archive and audience (`marksSitemapStale`,
   * S-W1). `ctx.subscribe` gates the handler on this module's presence.
   */
  ctx.subscribe('product.updated.v1', async (payload) => {
    const { changedFields } = payload as { changedFields?: readonly string[] };
    if (!marksSitemapStale(changedFields)) return;
    await ctx.cradle<SeoCradle>().seoSitemapService.markAllStale();
  });
  // S-W1 — an archived product leaves every sitemap (its `product.updated.v1`
  // `['archivedAt']` does too; this one also covers an emitter that announces only it).
  ctx.subscribe('product.archived.v1', async () => {
    await ctx.cradle<SeoCradle>().seoSitemapService.markAllStale();
  });
  // Feature 214 (FR-011) — a category URL is its effective key at the channel language: a
  // Channel or Channel × language key change (`category.url_keys.updated.v1`) and a Global key
  // change or activation change (`category.updated.v1`, which also carries the upgrade
  // announcement) both move what a sitemap lists.
  ctx.subscribe('category.url_keys.updated.v1', async () => {
    await ctx.cradle<SeoCradle>().seoSitemapService.markAllStale();
  });
  ctx.subscribe('category.updated.v1', async () => {
    await ctx.cradle<SeoCradle>().seoSitemapService.markAllStale();
  });

  // Spec 213 (FR-039) — a redirect rule changed, or a channel's compiled map did: the addresses a
  // sitemap may list moved. The map event carries no revision and names no tier, and the
  // regeneration is lazy and per channel, so every cached document is marked stale.
  for (const event of [URL_REDIRECTS_RULES_CHANGED_EVENT, URL_REDIRECTS_MAP_COMPILED_EVENT]) {
    ctx.subscribe(event, async () => {
      await ctx.cradle<SeoCradle>().seoSitemapService.markAllStale();
    });
  }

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

  ctx.routes(async (app) => {
    const { seoMetaResolver, seoSitemapService, seoCrawlerFilePreview, seoStorefrontRevalidator, seoMetaImports, requireAdmin } =
      ctx.cradle<SeoCradle>();
    // The route registrar is where `app.log` exists, so the revalidator picks it up here.
    seoStorefrontRevalidator.setLogger(app.log);
    await registerSeoRoutes(app, {
      metaResolver: seoMetaResolver,
      sitemap: seoSitemapService,
      crawlerFilePreview: seoCrawlerFilePreview,
      metaImports: seoMetaImports,
      requireAdmin,
      // Resolved per call, like the sitemap's own read of the same port.
      settings: lazyPort<SeoRouteSettingsPort>(ctx, 'settingsReadPort'),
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
  SitemapCache,
];
