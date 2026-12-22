import type { EntityManager } from '@mikro-orm/postgresql';
import type { CatalogAttributeReadPort, CatalogCategoryReadPort, CatalogProductFilterPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import {
  lazyPort,
  type ModuleContext,
  type RequireAdminFactory,
  type SalesChannelMembershipPort,
  type SalesChannelResolutionPort,
} from '@endora-commerce/platform/kernel';
import { FilterLandingPage } from './entities/filter-landing-page.entity.js';
import { FilterLandingPageLanguage } from './entities/filter-landing-page-language.entity.js';
import { registerFilterLandingPageAdminRoutes } from './routes.admin.js';
import { LandingPageAdminService, type LandingCatalog, type LandingChannels } from './services/landing-page-admin.service.js';
import { createLandingPageStore } from './services/landing-page-store.js';
import { LandingPageWriter } from './services/landing-page-writer.js';

/**
 * `filter_landing_pages` — composition root (`specs/218-filter-landing-pages/`).
 *
 * The writer, the admin service over the Command Bus and the admin routes. Every port another
 * module owns — the catalogue's and the kernel's channel ports — is resolved per call through
 * `lazyPort`, never captured, so a re-composition is seen by the next call.
 */
export interface FilterLandingPagesCradle {
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly filterLandingPageWriter: LandingPageWriter;
  readonly filterLandingPageAdminService: LandingPageAdminService;
}

export function registerModule(ctx: ModuleContext): void {
  const categoryPort = lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort');
  const attributePort = lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort');
  const productFilterPort = lazyPort<CatalogProductFilterPort>(ctx, 'catalogProductFilterPort');
  const channelPort = lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort');
  const membershipPort = lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort');

  const catalog: LandingCatalog = {
    attributes: () => attributePort.listAll(),
    categories: (ids) => (ids.length === 0 ? Promise.resolve([]) : categoryPort.findByIds(ids)),
    reachablePaths: (ids, channelId) => categoryPort.reachableStorefrontPaths(ids, channelId),
    productIdsInSubtree: (categoryId) => categoryPort.listProductIdsInSubtree(categoryId),
    countSellable: (query) => productFilterPort.countSellable(query),
  };

  const channels: LandingChannels = {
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
          }),
      )
      .singleton(),

    filterLandingPageAdminService: ctx
      .asFunction(
        ({ emFactory, commandBus, filterLandingPageWriter }: FilterLandingPagesCradle) =>
          new LandingPageAdminService({ emFactory, commandBus, writer: filterLandingPageWriter, catalog, channels }),
      )
      .singleton(),
  });

  ctx.routes(async (app) => {
    const { filterLandingPageAdminService, requireAdmin } = ctx.cradle<FilterLandingPagesCradle>();
    await registerFilterLandingPageAdminRoutes(app, { service: filterLandingPageAdminService, requireAdmin });
  });
}

export const entities = [FilterLandingPage, FilterLandingPageLanguage];
