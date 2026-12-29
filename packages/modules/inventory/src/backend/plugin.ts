import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { EventBus } from '@endora-commerce/platform/events';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { AvailabilityNotificationService } from './services/availability-notification-service.js';
import { AvailabilityWorker } from './services/availability-worker.js';
import { CsvStockImporter } from './services/csv-stock-importer.js';
import { perVariantProducts } from './services/stock-scope.js';
import type { StockImportNotifier } from './services/stock-import-notices.js';
import { InventoryStockReadService } from './services/inventory-read-port.js';
import { createOrderWarehouses } from './services/order-warehouses.js';
import { ThresholdSettingsMirror } from './services/threshold-settings-mirror.js';
import { WarehouseService } from './services/warehouse-service.js';
import { StockLevelService } from './services/stock-level-service.js';
import { WarehouseChannelService } from './services/warehouse-channel-service.js';
import { ThresholdAdminService } from './services/threshold-admin-service.js';
import {
  LowStockAlertService,
  type InventoryTemplateEmailPort,
  type InventoryTranslate,
} from './services/low-stock-alert-service.js';
import { registerInventoryRoutes } from './routes.js';
import { registerInventoryAdminRoutes } from './routes.admin.js';
import { registerInventoryExternalRoutes, type InventoryApiKeyGate } from './routes.external.js';
import { StockSyncService } from './services/stock-sync-service.js';
import type { InventoryProductVisibility } from './services/admin-product-visibility.js';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import type {
  CatalogCategoryReadPort,
  CatalogCategoryCommandPort,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  DictionaryValidator,
  EmailMailerPort,
  OrderExternalReferencePort,
} from '@endora-commerce/contracts';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';

/**
 * Composition root for the inventory module — feature 010.
 *
 * Adds WarehouseService + StockLevelService alongside the existing
 * AvailabilityNotificationService. Routes are registered via the
 * plug-in factory so test harnesses get the same wiring.
 */
export interface InventoryModuleOptions {
  emFactory: () => EntityManager;
  /**
   * The three reads and one write this module performs across a boundary
   * (feature 075, Phase C). Required, not optional: `catalog` and
   * `customer_accounts` are declared dependencies, and an optional port is a
   * composition that silently answers without them — which is exactly what an
   * entity import was.
   */
  catalogProducts: CatalogProductReadPort;
  catalogCategories: CatalogCategoryReadPort;
  catalogCategoryCommands: CatalogCategoryCommandPort;
  customerAccounts: CustomerAccountReadPort;
  /**
   * Spec 202 (T052, FR-083) — `product_visibility_rules`' scope for the admin
   * stock lists, presence-decided by the wiring (`degrades-without`). Absent
   * (fixtures), the lists are not narrowed.
   */
  productVisibility?: InventoryProductVisibility;
  /** Spec 202 — the acting administrator of an admin request, for {@link productVisibility}. */
  resolveAdminUserId?: (req: FastifyRequest) => string;
  /**
   * `catalogProductAvailabilityPort`, owned by `catalog` (feature 163) — the
   * notify-when-available seam and the storefront stock figure answer only
   * about a product available at the request's (channel, language) to the
   * caller; membership of the request channel (Constitution XII) is part of
   * that answer. Required for the same reason the four ports above are: an
   * optional gate is a composition that answers without one.
   */
  catalogAvailability: CatalogProductAvailabilityPort;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  resolveCustomerContext: (req: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string;
  };
  /** When supplied, the admin stock-level read + set routes are registered. */
  requireAdmin?: RequireAdminFactory;
  /** Optional event bus for `inventory.adjusted.v1` emission. */
  eventBus?: EventBus;
  /** Optional channel resolver — when supplied, storefront-public stock
   *  reads scope cumulative on-hand to the caller's channel binding. */
  channelResolver?: SalesChannelResolutionPort;
  /** Optional settings service used to read the inventory.display_mode key
   *  for the storefront-public display-mode endpoint. */
  settingsService?: SettingsReadPort;
  /**
   * `emailMailer`, owned by `email`, as its published contract (feature 075).
   * Required: the `ConsoleMailer` default this used to fall back to was a value
   * import of another module's driver, and it has had no reachable caller since
   * the container started resolving `emailMailer` for every composition.
   */
  mailer: EmailMailerPort;
  /**
   * Feature 047 — the admin-editable template path for inventory e-mails, `transactional_emails`'
   * `templateEmailPort`. Required since issue #1256: the stock worker renders the back-in-stock
   * template through it, and the owner is a non-deactivatable declared dependency.
   */
  templateEmail: InventoryTemplateEmailPort;
  /**
   * Issue #2581 — this module's bundle, through `_i18n`'s `adminI18nService`: the
   * low-stock alert's fallback text in the system-default channel's language.
   * Optional; when omitted the fallback is English.
   */
  translate?: InventoryTranslate;
  /** Channel id used to read inventory.* settings for low-stock alerts. */
  settingsChannelId?: string;
  /** Lazy lookup for the system-default channel id; used by the
   *  threshold-settings mirror. Falls back to {@link channelResolver}
   *  when omitted. */
  resolveSystemDefaultChannelId?: () => Promise<string | null>;
  dictionaryValidator?: DictionaryValidator;
  /**
   * The Command Bus every write of this module's admin screens runs on
   * (Principle XIII): `low_stock_threshold.update` (issue #1973), and the
   * warehouse, channel assignment, stock level and CSV import writes (issue
   * #2474). Required: none of them has an unaudited path.
   */
  commandBus: CommandBus;
  /**
   * Feature 026 US4 — the Organization's own warehouses. They narrow the shop's stock figure and
   * the back-in-stock message; none or `null` narrows nothing.
   */
  organizationWarehouses: (organizationId: string) => Promise<string[] | null>;
  /** The Organization of the caller; `null` for an anonymous request. */
  organizationIdOf: (req: FastifyRequest) => string | null;
  /**
   * `specs/219-erp-stock-sync/` — `orders`' external references, which a stock
   * synchronisation's completion asks which allocations the ERP already holds
   * (FR-016). Resolved per use.
   */
  orderReferences: OrderExternalReferencePort;
  /** Issue #3589 — tells what a warehouse's stock file changed. */
  stockImportNotifier?: Pick<StockImportNotifier, 'announce' | 'announceProducts'>;
  /**
   * `api_keys`' gate for the ERP's stock synchronisation routes. When supplied,
   * `/api/v1/external/inventory/stock-syncs` is registered.
   */
  requireApiKey?: InventoryApiKeyGate;
}

/**
 * The three event handlers this module owns, exposed so `backend.ts` can
 * register them through `ctx.subscribe` (issue #107).
 *
 * They were attached here with a bare `eventBus.on`, which is why a switched-off
 * `inventory` still mailed back-in-stock notices, still mailed low-stock alerts
 * and still wrote the mirrored threshold row.
 */
export interface InventoryModuleHandle {
  availabilityWorker: AvailabilityWorker;
  lowStockAlertService: LowStockAlertService;
  /** Absent when this composition wired no settings service. */
  thresholdSettingsMirror: ThresholdSettingsMirror | undefined;
}

export interface InventoryModuleResult {
  plugin: (app: FastifyInstance) => Promise<void>;
  handle: InventoryModuleHandle;
}

export function inventoryModule(options: InventoryModuleOptions): InventoryModuleResult {
  const mailer = options.mailer;
  const orderWarehouses = createOrderWarehouses(
    new InventoryStockReadService(options.emFactory),
    options.organizationWarehouses,
  );
  const availabilityWorker = new AvailabilityWorker(
    options.emFactory,
    mailer,
    options.catalogProducts,
    options.customerAccounts,
    options.catalogAvailability,
    options.templateEmail,
    orderWarehouses,
  );
  const lowStockAlertService = new LowStockAlertService(
    options.emFactory,
    mailer,
    options.catalogProducts,
    options.settingsService,
    options.settingsChannelId,
    options.templateEmail,
    {
      // Owner ruling Q6 (issue #2581) — the alert's one language: the system-default
      // channel's default language, handed to the template send and the fallback.
      ...(options.channelResolver
        ? {
            resolveAlertLanguage: async (): Promise<string | null> =>
              (await options.channelResolver!.getSystemDefault()).defaultLanguage || null,
          }
        : {}),
      ...(options.translate ? { translate: options.translate } : {}),
    },
  );

  let thresholdSettingsMirror: ThresholdSettingsMirror | undefined;
  if (options.settingsService) {
    // D-48 — the last branch used to be `sysDefault?.id ?? null`, which
    // mirrored the threshold settings platform-wide on a branch the platform
    // guarantees against. `null` here now means only what it always should
    // have: this composition wired no channel resolver at all.
    const resolveChannelId =
      options.resolveSystemDefaultChannelId ??
      (async (): Promise<string | null> => {
        if (options.settingsChannelId) return options.settingsChannelId;
        if (!options.channelResolver) return null;
        return (await options.channelResolver.getSystemDefault()).id;
      });
    thresholdSettingsMirror = new ThresholdSettingsMirror(
      options.emFactory,
      options.settingsService,
      resolveChannelId,
    );
  }

  const plugin = async (app: FastifyInstance): Promise<void> => {
    const availabilityService = new AvailabilityNotificationService(
      options.emFactory,
      options.catalogProducts,
      options.customerAccounts,
      options.catalogAvailability,
      orderWarehouses,
      mailer,
      options.templateEmail,
    );
    const warehouseChannelService = new WarehouseChannelService(options.emFactory, options.commandBus);
    const stockLevelService = new StockLevelService(
      options.emFactory,
      options.catalogProducts,
      options.catalogCategories,
      options.commandBus,
    );
    const thresholdAdminService = new ThresholdAdminService(
      options.emFactory,
      options.catalogCategories,
      options.catalogCategoryCommands,
      options.catalogProducts,
      options.commandBus,
    );
    const stockSyncService = new StockSyncService({
      emFactory: options.emFactory,
      commandBus: options.commandBus,
      catalogProducts: options.catalogProducts,
      orderReferences: options.orderReferences,
      lowStockAlerts: lowStockAlertService,
      ...(options.stockImportNotifier ? { notifier: options.stockImportNotifier } : {}),
      ...(options.eventBus ? { eventBus: options.eventBus } : {}),
    });
    if (options.requireApiKey) {
      await registerInventoryExternalRoutes(app, { stockSyncService, requireApiKey: options.requireApiKey });
    }
    await registerInventoryRoutes(app, {
      emFactory: options.emFactory,
      catalogProducts: options.catalogProducts,
      catalogCategories: options.catalogCategories,
      customerAccounts: options.customerAccounts,
      catalogAvailability: options.catalogAvailability,
      availabilityService,
      requireCustomer: options.requireCustomer,
      resolveCustomerContext: options.resolveCustomerContext,
      stockLevelService,
      ...(options.channelResolver ? { channelResolver: options.channelResolver } : {}),
      ...(options.settingsService ? { settingsService: options.settingsService } : {}),
      orderWarehouses,
      organizationIdOf: options.organizationIdOf,
    });
    if (options.requireAdmin) {
      const warehouseService = new WarehouseService(
        options.emFactory,
        options.commandBus,
        options.dictionaryValidator,
      );
      const csvStockImporter = new CsvStockImporter(
        options.catalogProducts,
        options.commandBus,
        options.eventBus,
        options.stockImportNotifier,
        (productIds) => perVariantProducts(options.emFactory(), productIds),
      );
      await registerInventoryAdminRoutes(app, {
        emFactory: options.emFactory,
        catalogProducts: options.catalogProducts,
        warehouseService,
        stockLevelService,
        warehouseChannelService,
        thresholdAdminService,
        lowStockAlertService,
        availabilityNotificationService: availabilityService,
        csvStockImporter,
        stockSyncService,
        requireAdmin: options.requireAdmin,
        // Each on its own: visibility without the resolver must reach the routes, which refuse it.
        ...(options.productVisibility ? { productVisibility: options.productVisibility } : {}),
        ...(options.resolveAdminUserId ? { resolveAdminUserId: options.resolveAdminUserId } : {}),
      });
    }
  };

  return { plugin, handle: { availabilityWorker, lowStockAlertService, thresholdSettingsMirror } };
}
