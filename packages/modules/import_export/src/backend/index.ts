import type {
  CatalogAttributeReadPort,
  CatalogBulkImportPort,
  CatalogCategoryReadPort,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  InventoryStockImportPort,
  InventoryStockReadPort,
  OrderReadPort,
  OrganizationDetailsPort,
  OrganizationRoleReadPort,
  SeoMetaOverrideCommandPort,
  SeoMetaOverrideReadPort,
  FilterLandingPageCommandPort,
  FilterLandingPageReadPort,
  ProductReviewImportPort,
  UrlRedirectRuleCommandPort,
  UrlRedirectRuleReadPort,
} from '@endora-commerce/contracts';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { effectiveState, lazyPort } from '@endora-commerce/platform/kernel';
import type { AdminProductVisibilityPort } from '@endora-commerce/contracts';
import type { FastifyRequest } from 'fastify';
import type {
  RequireAdminAnyFactory,
  RequireAdminFactory,
  SalesChannelResolutionPort,
} from '@endora-commerce/platform/kernel';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { ImportExportService } from './services/import-export-service.js';
import { ImportProfileService } from './services/import-profile.service.js';
import { ImportProfile } from './entities/import-profile.entity.js';
import { registerCsvBodyParser, registerImportExportRoutes } from './routes.js';

/**
 * `import_export` — the shortest conversion in the wave (feature 072, wave 2,
 * T122).
 *
 * Nothing about it is unusual, which is worth one sentence rather than none:
 * the module took two arguments, both roots passed both, and neither consumed its
 * handle. Feature 174 gave it its first entity and migration (import profiles,
 * `import_profiles`), so it now leaves that table behind when removed.
 *
 * The one thing to preserve is the `text/csv` body parser. It is registered
 * inside `ctx.routes`, which hands this module an **encapsulated** Fastify
 * context, so the parser applies to this module's routes and nowhere else.
 * That is what we want — a CSV parser is not something the rest of the platform
 * should acquire because one admin endpoint accepts a CSV upload — and it is
 * also stricter than the old arrangement, where the plugin was registered onto
 * whatever context a root handed it.
 */

export interface ImportExportCradle {
  readonly requireAdmin: RequireAdminFactory;
  readonly requireAdminAny: RequireAdminAnyFactory;
  readonly importExportService: ImportExportService;
  readonly importProfileService: ImportProfileService;
  readonly emFactory: () => EntityManager;
  readonly commandBus: CommandBus;
}

export function registerModule(ctx: ModuleContext): void {
  const productVisibilityPort = lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort');
  ctx.di.register({
    /**
     * D-74 — the seven edges, all of them ports now.
     *
     * Each is a `lazyPort`, so the owner's presence gate is asked at the call
     * rather than at construction; the service also probes presence *before* it
     * offers an entity, which is what turns a switched-off owner into an entity
     * this deployment does not have rather than a 503 an operator has to read.
     */
    importExportService: ctx
      .asFunction(
        () =>
          new ImportExportService({
            catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            catalogCategories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
            catalogBulkImport: lazyPort<CatalogBulkImportPort>(ctx, 'catalogBulkImportPort'),
            inventoryStock: lazyPort<InventoryStockReadPort>(ctx, 'inventoryStockReadPort'),
            inventoryStockImport: lazyPort<InventoryStockImportPort>(
              ctx,
              'inventoryStockImportPort',
            ),
            orders: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
            customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            // Feature 174 — the products file's attributes, channel memberships and channels.
            catalogAttributes: lazyPort<CatalogAttributeReadPort>(ctx, 'catalogAttributeReadPort'),
            catalogAvailability: lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
            // A kernel registration: no module edge, nothing to switch off.
            salesChannels: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
            organizationRoles: lazyPort<OrganizationRoleReadPort>(ctx, 'organizationRoleReadPort'),
            // Spec 213 — the URL redirects file, read and written through `url_redirects`' ports.
            urlRedirectRules: lazyPort<UrlRedirectRuleReadPort>(ctx, 'urlRedirectRuleReadPort'),
            urlRedirectRuleCommands: lazyPort<UrlRedirectRuleCommandPort>(ctx, 'urlRedirectRuleCommandPort'),
            // Spec 215 — the product reviews file.
            productReviews: lazyPort<ProductReviewImportPort>(ctx, 'productReviewImportPort'),
            // Spec 218 — the filter landing pages file.
            filterLandingPages: lazyPort<FilterLandingPageReadPort>(ctx, 'filterLandingPageReadPort'),
            filterLandingPageCommands: lazyPort<FilterLandingPageCommandPort>(ctx, 'filterLandingPageCommandPort'),
            // Spec 216 — the SEO metadata sheet, read and written through `seo`'s ports.
            seoMetaOverrides: lazyPort<SeoMetaOverrideReadPort>(ctx, 'seoMetaOverrideReadPort'),
            seoMetaOverrideCommands: lazyPort<SeoMetaOverrideCommandPort>(ctx, 'seoMetaOverrideCommandPort'),
          }),
      )
      .singleton(),

    /** Feature 174 (FR-048) — import profiles; every write a Command (Constitution XIII). */
    importProfileService: ctx
      .asFunction(
        ({ emFactory, commandBus }: ImportExportCradle) => new ImportProfileService({ emFactory, commandBus }),
      )
      .singleton(),
  });

  ctx.routes(async (app) => {
    const { importExportService, importProfileService, requireAdmin, requireAdminAny } =
      ctx.cradle<ImportExportCradle>();
    // A raw `text/csv` body, so `POST /admin/import/:entity` needs no multipart
    // machinery. Scoped to this module's context by `ctx.routes`; bytes, decoded by the route as
    // UTF-8 or refused (spec 216, FR-027).
    registerCsvBodyParser(app);
    await registerImportExportRoutes(app, {
      service: importExportService,
      profiles: importProfileService,
      requireAdmin,
      requireAdminAny,
      // Spec 202 (FR-085) — `degrades-without`: presence decided here, in front of the port; a
      // call made while present is not caught.
      productScopeNarrowed: async (request) => {
        if (!effectiveState.isPresent('product_visibility_rules')) return false;
        const adminUserId = ctx.cradle<{ adminContextResolver: (r: FastifyRequest) => { adminUserId: string } }>().adminContextResolver(request).adminUserId;
        const scope = await productVisibilityPort.resolveScope(adminUserId);
        return scope.kind === 'restricted' || scope.kind === 'no_category';
      },
    });
  });
}


/**
 * The module's persisted entity classes (D-168). Feature 174 added the first, the import
 * profile, together with the module's first migration (`./migrations`).
 */
export const entities = [ImportProfile];
