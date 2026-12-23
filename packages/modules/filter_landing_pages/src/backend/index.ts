import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  FILTER_LANDING_PAGES_CHANGED_EVENT,
  permissionsNotHeld,
  type AdminI18nTranslatePort,
  type AdminViewerContext,
  type AssetReadPort,
  type AssetReferenceRegistryPort,
  type CatalogAttributeReadPort,
  type CatalogCategoryReadPort,
  type CatalogProductFilterPort,
  type FilterLandingPageCommandPort,
  type FilterLandingPageReadPort,
  type PermissionReadPort,
  type SeoSitemapSourceRegistry,
  type UrlAddressSourceRegistryPort,
  type UrlRedirectRuleReadPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import { StorefrontRevalidator } from '@endora-commerce/platform/http';
import {
  effectiveState,
  enterSystemScope,
  lazyPort,
  type ModuleContext,
  type RequireAdminFactory,
  type SalesChannelMembershipPort,
  type SalesChannelResolutionPort,
  type SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { FilterLandingPage } from './entities/filter-landing-page.entity.js';
import { FilterLandingPageLanguage } from './entities/filter-landing-page-language.entity.js';
import { registerFilterLandingPageAdminRoutes } from './routes.admin.js';
import { registerFilterLandingPageStorefrontRoutes } from './routes.storefront.js';
import { LandingPageAdminService, type LandingCatalog, type LandingChannels } from './services/landing-page-admin.service.js';
import {
  createLandingEmptinessRead,
  LandingPageIndex,
  type LandingIndexPublisher,
  type LandingIndexSubscriber,
} from './services/landing-page-index.js';
import { createLandingAddressSource } from './services/address-source.js';
import { LandingPageImportService, readOncePerRun } from './services/landing-page-import.js';
import { registerLandingPageAssetReferences } from './services/landing-page-asset-references.js';
import {
  anyLandingPage,
  createLandingAddressStore,
  createLandingPageReadStore,
  createLandingPageStore,
  landingPagesOfCategories,
} from './services/landing-page-store.js';
import { configuredStorefrontOrigin } from './services/storefront-origin.js';
import { createLandingSitemapSource, reportLandingChange, type LandingSitemapSource } from './services/sitemap-source.js';
import { LandingPageWriter } from './services/landing-page-writer.js';
import {
  CategoryChangeBatch,
  CHANNEL_CATEGORIES_EVENTS,
  ChannelCategoriesBatch,
  createLandingChangedHandler,
  FILTER_LANDING_PAGES_CATEGORY_EVENTS,
  LANDING_CATEGORY_CHANGES_COLLECTED_EVENT,
} from './subscribers.js';

/**
 * `filter_landing_pages` — composition root (`specs/218-filter-landing-pages/`).
 *
 * The writer, the admin service over the Command Bus and the admin routes; the per-channel landing
 * index behind the storefront routes, dropped across processes on `b2b:filter_landing_pages:changed`;
 * the subscribers that re-announce category changes in landing ids and drop the index and the
 * storefront's copies after every change. Every port another module owns — the catalogue's and the
 * kernel's channel ports — is resolved per call through `lazyPort`, never captured, so a
 * re-composition is seen by the next call.
 */
export interface FilterLandingPagesCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly eventBus: EventBus;
  readonly requireAdmin: RequireAdminFactory;
  /** Owned by `assets_library`: refuses deleting a file a record still embeds. */
  readonly assetReferenceRegistry: AssetReferenceRegistryPort;
  readonly redis: LandingIndexPublisher;
  /** The shared subscriber connection of the composition. */
  readonly redisSubscriber: LandingIndexSubscriber;
  readonly filterLandingPageWriter: LandingPageWriter;
  readonly filterLandingPageAdminService: LandingPageAdminService;
  readonly filterLandingPageImportService: LandingPageImportService;
  readonly filterLandingPageIndex: LandingPageIndex;
  readonly filterLandingPagesRevalidator: StorefrontRevalidator;
  /** Spec 217 — this module's pages in every channel's sitemap. */
  readonly filterLandingPagesSitemapSource: LandingSitemapSource;
}

/** What an administrator needs for the import to look up a category or an attribute the file names. */
const CATALOG_READ_PERMISSION = 'catalog:read';
/** The landing pages' own read permission: the address source shows, resolves and names a page only under it (research R-9). */
const FILTER_LANDING_PAGES_READ_PERMISSION = 'filter_landing_pages:read';

const SUBSCRIBER_SCOPE_REASON = 'filter_landing_pages: follow a landing page or category change';

export function registerModule(ctx: ModuleContext): void {
  const categoryPort = lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort');
  const attributePort = lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort');
  const productFilterPort = lazyPort<CatalogProductFilterPort>(ctx, 'catalogProductFilterPort');
  const channelPort = lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort');
  const membershipPort = lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort');

  const settingsPort = lazyPort<SettingsReadPort>(ctx, 'settingsReadPort');
  const assetPort = lazyPort<AssetReadPort>(ctx, 'assetReadPort');

  const catalog: LandingCatalog = {
    attributes: () => attributePort.listAll(),
    categories: (ids) => (ids.length === 0 ? Promise.resolve([]) : categoryPort.findByIds(ids)),
    allCategories: () => categoryPort.listAll({ liveOnly: true }),
    reachablePaths: (ids, channelId) => categoryPort.reachableStorefrontPaths(ids, channelId),
    productIdsInSubtree: (categoryId) => categoryPort.listProductIdsInSubtree(categoryId),
    countSellable: (query) => productFilterPort.countSellable(query),
  };

  const channels: LandingChannels = {
    listAll: () => channelPort.listAll(),
    storefrontOrigin: (channelId) =>
      configuredStorefrontOrigin(() => settingsPort.get('sales_channels.storefront_url', channelId, z.string()), process.env['STOREFRONT_BASE_URL']),
    getById: async (id) => (await channelPort.getById(id)) ?? null,
    productsInChannel: (channelId, productIds) => membershipPort.filterEntityIdsAvailableInChannel(channelId, 'product', [...productIds]),
  };

  ctx.di.register({
    filterLandingPageWriter: ctx
      .asFunction(
        ({ emFactory }: FilterLandingPagesCradle) =>
          new LandingPageWriter({
            store: createLandingPageStore(emFactory),
            channel: async (id) => {
              const channel = await channels.getById(id);
              return channel === null ? null : { id: channel.id, code: channel.code, languages: channel.languages, defaultLanguage: channel.defaultLanguage };
            },
            categoryExists: async (id) => (await categoryPort.findById(id, { liveOnly: true })) !== null,
            attributes: () => catalog.attributes(),
            assets: assetPort,
          }),
      )
      .singleton(),

    filterLandingPageAdminService: ctx
      .asFunction(
        ({ emFactory, commandBus, filterLandingPageWriter }: FilterLandingPagesCradle) =>
          new LandingPageAdminService({
            emFactory,
            commandBus,
            writer: filterLandingPageWriter,
            catalog,
            channels,
            // T073 — `degrades-without` url_redirects: presence first, the port resolved per use after it.
            redirectShadows: {
              isPresent: () => effectiveState.isPresent('url_redirects'),
              port: () => lazyPort<UrlRedirectRuleReadPort>(ctx, 'urlRedirectRuleReadPort'),
            },
          }),
      )
      .singleton(),

    /** The import/export centre's file, behind the two ports below (research R-13). */
    filterLandingPageImportService: ctx
      .asFunction(
        ({ emFactory, commandBus, eventBus }: FilterLandingPagesCradle) =>
          new LandingPageImportService({
            emFactory,
            commandBus,
            emit: (event) => eventBus.emit(FILTER_LANDING_PAGES_CHANGED_EVENT as never, event as never),
            channels: () => channelPort.listAll(),
            mayReadCatalog: async (adminUserId) =>
              adminUserId === null ||
              permissionsNotHeld([CATALOG_READ_PERMISSION], await lazyPort<PermissionReadPort>(ctx, 'permissionService').listPermissions(adminUserId)).length === 0,
            categories: (ids) => (ids === undefined ? categoryPort.listAll({ liveOnly: true }) : categoryPort.findByIds(ids, { liveOnly: true })),
            attributes: () => catalog.attributes(),
            emptiness: () =>
              createLandingEmptinessRead(
                readOncePerRun({
                  attributes: () => catalog.attributes(),
                  productIdsInSubtree: (categoryId) => catalog.productIdsInSubtree(categoryId),
                  productsInChannel: (channelId, ids) => channels.productsInChannel(channelId, ids),
                  listSellable: (query) => productFilterPort.listSellable(query),
                }),
              ),
            categoryPaths: (categoryIds, channelId) => catalog.reachablePaths(categoryIds, channelId),
            // `shadows_redirect` — `degrades-without` url_redirects, as the editor's save (T073).
            redirectShadows: {
              isPresent: () => effectiveState.isPresent('url_redirects'),
              port: () => lazyPort<UrlRedirectRuleReadPort>(ctx, 'urlRedirectRuleReadPort'),
            },
            translate: async (key, language, params) => {
              const sentence = await lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('filter_landing_pages', key, language, params);
              return sentence === `filter_landing_pages.${key}` ? null : sentence;
            },
          }),
      )
      .singleton(),

    /**
     * The per-channel landing index both storefront routes read (research R-7, R-20). Its
     * emptiness read is the editor's count rule with `limit: 1`: the subtree ∩ the channel's
     * product membership, the landing filter, effective availability at (channel, L).
     */
    filterLandingPageIndex: ctx
      .asFunction(
        ({ emFactory, redis }: FilterLandingPagesCradle) =>
          new LandingPageIndex({
            source: {
              ...createLandingPageReadStore(emFactory),
              channel: (id) => channels.getById(id),
              attributes: () => catalog.attributes(),
              reachablePaths: (ids, channelId) => catalog.reachablePaths(ids, channelId),
              hasProducts: createLandingEmptinessRead({
                attributes: () => catalog.attributes(),
                productIdsInSubtree: (categoryId) => catalog.productIdsInSubtree(categoryId),
                productsInChannel: (channelId, ids) => channels.productsInChannel(channelId, ids),
                listSellable: (query) => productFilterPort.listSellable(query),
              }),
            },
            publisher: redis,
            log: { warn: (obj, msg) => ctx.log.warn(obj, msg) },
          }),
      )
      .singleton(),

    /** The `landing` source of every channel's sitemap (`services/sitemap-source.ts`). */
    filterLandingPagesSitemapSource: ctx
      .asFunction(({ emFactory, filterLandingPageIndex }: FilterLandingPagesCradle) =>
        createLandingSitemapSource({
          activePages: createLandingPageReadStore(emFactory).activePages,
          attributes: () => catalog.attributes(),
          reachablePaths: (ids, channelId) => catalog.reachablePaths(ids, channelId),
          nonEmpty: (channelId, page, languageCode) => filterLandingPageIndex.nonEmpty(channelId, page, languageCode),
        }),
      )
      .singleton(),

    /**
     * Drops the storefront's tagged landing reads (`FILTER_LANDING_PAGE_STOREFRONT_CACHE_TAGS`)
     * after every change. A no-op unless `STOREFRONT_BASE_URL` and `REVALIDATE_SECRET` are set.
     */
    filterLandingPagesRevalidator: ctx
      .asFunction(() => new StorefrontRevalidator({ baseUrl: process.env['STOREFRONT_BASE_URL'], secret: process.env['REVALIDATE_SECRET'] }))
      .singleton(),
  });

  /** The import/export centre's export. Gated: with this module off it answers `MODULE_DISABLED`. */
  ctx.di.providePort<FilterLandingPageReadPort>(
    'filterLandingPageReadPort',
    ctx
      .asFunction(({ filterLandingPageImportService }: FilterLandingPagesCradle): FilterLandingPageReadPort => ({
        exportRows: (filter, cursor, limit) => filterLandingPageImportService.exportRows(filter, cursor, limit),
      }))
      .singleton(),
  );

  /** The import: one `filter_landing_page.import` Command per applied file; the caller is the permission gate. */
  ctx.di.providePort<FilterLandingPageCommandPort>(
    'filterLandingPageCommandPort',
    ctx
      .asFunction(({ filterLandingPageImportService }: FilterLandingPagesCradle): FilterLandingPageCommandPort => ({
        importRows: (rows, options) => filterLandingPageImportService.importRows(rows, options),
      }))
      .singleton(),
  );

  /**
   * `filter_landing_pages.changed.v1` — from every Command (`cause: 'write'`) and from the category
   * re-announcements below (`cause: 'category'`): every process drops the named channels' indexes,
   * the storefront drops `all` and each named category's tag.
   */
  ctx.subscribe(FILTER_LANDING_PAGES_CHANGED_EVENT, (payload) =>
    enterSystemScope(SUBSCRIBER_SCOPE_REASON, () => {
      const { filterLandingPageIndex, filterLandingPagesRevalidator } = ctx.cradle<FilterLandingPagesCradle>();
      return createLandingChangedHandler({ index: filterLandingPageIndex, revalidate: (tags) => filterLandingPagesRevalidator.revalidate(tags) })(payload);
    }),
  );

  /**
   * The three category events, re-announced in landing ids (research R-9, review S2): the subtree
   * for `category.updated.v1`, the category's own pages for `category.url_keys.updated.v1` and
   * `category.deleted.v1`. Each is collected, and the signal emitted after it announces all that is
   * collected at once — {@link LANDING_CATEGORY_CHANGES_COLLECTED_EVENT} says why a signal and not a
   * timer. One signal per event, not one per batch: a signal lost to a switch-off then never leaves a
   * batch waiting for a signal nobody sends.
   */
  const signalCollected = () =>
    ctx.cradle<FilterLandingPagesCradle>().eventBus.emit(LANDING_CATEGORY_CHANGES_COLLECTED_EVENT, { eventId: randomUUID(), occurredAt: new Date().toISOString() });
  const categoryChanges = new CategoryChangeBatch();
  for (const eventName of FILTER_LANDING_PAGES_CATEGORY_EVENTS) {
    ctx.subscribe(eventName, (payload) => {
      if (categoryChanges.collect(eventName, payload)) signalCollected();
    });
  }
  ctx.subscribe(LANDING_CATEGORY_CHANGES_COLLECTED_EVENT, () =>
    enterSystemScope(SUBSCRIBER_SCOPE_REASON, () => {
      const { emFactory, eventBus } = ctx.cradle<FilterLandingPagesCradle>();
      return categoryChanges.announce({
        listCategories: () => categoryPort.listAll(),
        hasLandingPages: () => anyLandingPage(emFactory),
        landingPagesOf: (categoryIds) => landingPagesOfCategories(emFactory, categoryIds),
        emit: (event) => eventBus.emit(FILTER_LANDING_PAGES_CHANGED_EVENT as never, event as never),
      });
    }),
  );

  /**
   * The files the Page Builder documents embed, for `assets_library`'s reference registry. A
   * **contribution** hook with no presence probe: switched off, the module still owns its pages, so
   * deleting a file they embed must still be refused.
   */
  ctx.onBoot(() => {
    const { assetReferenceRegistry, emFactory } = ctx.cradle<FilterLandingPagesCradle>();
    registerLandingPageAssetReferences(assetReferenceRegistry, emFactory);
  });

  /**
   * `specs/217-sitemap-index/` — the `landing` source of every channel's sitemap. A **contribution**
   * hook: it pushes an inert source and carries no presence probe; the registry enumerates only
   * sources whose contributor is present, and fails a build whose present contributor has none.
   */
  ctx.onBoot(() => {
    lazyPort<SeoSitemapSourceRegistry>(ctx, 'seoSitemapSourceRegistry').register(ctx.cradle<FilterLandingPagesCradle>().filterLandingPagesSitemapSource);
  });

  /**
   * What changes those pages, reported to the sitemap. Beside the index's own subscriber above, and
   * after it, so this process renders with the emptiness records already dropped.
   */
  ctx.subscribe(FILTER_LANDING_PAGES_CHANGED_EVENT, (payload) => reportLandingChange(ctx.cradle<FilterLandingPagesCradle>().filterLandingPagesSitemapSource, payload));

  /** Which categories a channel shows may have changed: every landing page there with it, once per commit. */
  const channelCategories = new ChannelCategoriesBatch();
  for (const eventName of CHANNEL_CATEGORIES_EVENTS) {
    ctx.subscribe(eventName, (payload) => {
      if (channelCategories.collect(eventName, payload)) signalCollected();
    });
  }
  ctx.subscribe(LANDING_CATEGORY_CHANGES_COLLECTED_EVENT, () =>
    enterSystemScope(SUBSCRIBER_SCOPE_REASON, () => {
      const { filterLandingPageIndex, filterLandingPagesRevalidator, filterLandingPagesSitemapSource } = ctx.cradle<FilterLandingPagesCradle>();
      return channelCategories.announce({
        index: filterLandingPageIndex,
        revalidate: (tags) => filterLandingPagesRevalidator.revalidate(tags),
        reportSitemap: (change) => filterLandingPagesSitemapSource.notify(change),
      });
    }),
  );

  /** Whether an administrator may read landing pages; the system (`null`) may. Resolved per call. */
  const mayReadLandingPages = async (viewer: AdminViewerContext): Promise<boolean> =>
    viewer.adminUserId === null ||
    permissionsNotHeld([FILTER_LANDING_PAGES_READ_PERMISSION], await lazyPort<PermissionReadPort>(ctx, 'permissionService').listPermissions(viewer.adminUserId)).length === 0;

  /**
   * `specs/218-filter-landing-pages/` T071 — the `filter_landing_page` address source for
   * `url_redirects` (research R-9): automatic redirects from a landing page's former addresses, and
   * landing pages as redirect targets. A **contribution** hook: it pushes an inert source into the
   * ungated registry and carries no presence probe; the registry lists only sources whose
   * contributor is present, and the platform drops the push when `url_redirects` is not composed.
   */
  ctx.onBoot(() => {
    lazyPort<UrlAddressSourceRegistryPort>(ctx, 'urlAddressSourceRegistry').register(
      createLandingAddressSource({
        store: createLandingAddressStore(() => ctx.cradle<FilterLandingPagesCradle>().emFactory()),
        channel: (id) => channels.getById(id),
        channels: () => channelPort.listAll(),
        attributes: () => catalog.attributes(),
        reachablePaths: (ids, channelId) => catalog.reachablePaths(ids, channelId),
        mayRead: mayReadLandingPages,
      }),
      'filter_landing_pages',
    );
  });

  /** Other processes' drops arrive on the changed channel. */
  ctx.onBoot(async () => {
    // Presence first, outside anything that could catch it (issue #146). A process booted with the
    // module off arms its subscriber on the presence install that switches it on, below.
    if (!effectiveState.isPresent('filter_landing_pages')) return;
    const { filterLandingPageIndex, redisSubscriber } = ctx.cradle<FilterLandingPagesCradle>();
    await filterLandingPageIndex.start(redisSubscriber);
  });

  ctx.routes(async (app) => {
    const { filterLandingPageAdminService, filterLandingPageIndex, filterLandingPagesRevalidator, requireAdmin } = ctx.cradle<FilterLandingPagesCradle>();
    filterLandingPagesRevalidator.setLogger(app.log);
    // Registered whatever the presence, on purpose: it is what notices the module coming on. `start`
    // is idempotent, and an install after a failed subscription tries it again.
    const stopFollowingPresence = effectiveState.onPresenceInstalled(() => {
      if (!effectiveState.isPresent('filter_landing_pages')) return;
      filterLandingPageIndex.start(ctx.cradle<FilterLandingPagesCradle>().redisSubscriber).catch((err: unknown) => {
        ctx.log.warn({ err }, 'filter_landing_pages: could not listen for other processes\' changes; the landing index expires within 60 s');
      });
    });
    app.addHook('onClose', async () => stopFollowingPresence());
    await registerFilterLandingPageAdminRoutes(app, { service: filterLandingPageAdminService, requireAdmin });
    await registerFilterLandingPageStorefrontRoutes(app, { index: filterLandingPageIndex });
  });
}

export const entities = [FilterLandingPage, FilterLandingPageLanguage];
