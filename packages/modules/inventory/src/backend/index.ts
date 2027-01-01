import type { Redis } from 'ioredis';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { DictionaryValidator,
  CatalogProductAvailabilityPort,
  DictionaryReferenceRegistryPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import type {
  AdminProductVisibilityPort,
  CatalogCategoryReadPort,
  CatalogCategoryCommandPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  EmailDefaultsRegistryPort,
  EmailMailerPort,
  InventoryAvailabilityPort,
  InventoryOrderabilityPort,
  InventoryFulfilmentPlanningPort,
  InventoryProductThresholdWritePort,
  InventoryStockImportPort,
  InventoryStockReadPort,
  OrderExternalReferencePort,
  OrderReadPort,
  OrganizationRestrictionPort,
  PromptActionToolRegistryPort,
  SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import { createDefinedOrderValidator } from './services/defined-order-validator.js';
import { readAllowNegativeStock } from './services/allow-negative-stock.js';
import { resolveAllocations, resolveEffectiveFulfilmentStrategy } from '@endora-commerce/contracts';
import type { AuditReferenceRegistryPort } from '@endora-commerce/contracts';
import type { AdminI18nTranslatePort } from '@endora-commerce/contracts';
import { AvailabilityNotificationOrganizationMergeParticipant, type AvailabilityNotificationMergeParticipantDeps } from './merge/organization-merge-participant.js';
/**
 * This module's own `EntityManager`-taking interface (feature 080, T048;
 * D-169), which cannot live beside the four above: `@endora-commerce/contracts`
 * may name no MikroORM type, because `admin` and `storefront` both compile it
 * (FR-034).
 */
import type { InventoryReservationApplyPort } from '../ports/index.js';
import type { AuditPort, ModuleContext } from '@endora-commerce/platform/kernel';
import {
  lazyPort,
  deferRequireAdmin,
} from '@endora-commerce/platform/kernel';
import { effectiveState } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { registerCustomerErasure } from './customer-erasure.js';
import { inventoryModule, type InventoryModuleOptions } from './plugin.js';
import type { AdjustedPayload } from './services/availability-worker.js';
import type { SettingsValueChangedPayload } from './services/threshold-settings-mirror.js';
import { StockLevelService } from './services/stock-level-service.js';
import { LineOrderabilityService } from './services/line-orderability.js';
import { InventoryStockReadService } from './services/inventory-read-port.js';
import { InventoryReservationApplyService } from './services/inventory-reservation-apply-port.js';
import { InventoryStockImportService } from './services/stock-import.service.js';
import { StockImportNotifier, deliverStockImportNotices, type StockImportNotices } from './services/stock-import-notices.js';
import { createStockImportNoticesQueue, startStockImportNotices } from './workers/stock-import-notices-worker.js';
import { InventoryProductThresholdWriteService } from './services/product-threshold-write.service.js';
import { WarehouseChannelReconciler } from './services/warehouse-channel-reconciler.js';
import { AVAILABILITY_BACK_IN_STOCK_DEFAULT, LOW_STOCK_ALERT_DEFAULT, LOW_STOCK_DIGEST_DEFAULT, STOCK_SYNC_VARIANTS_DEFAULT } from './email-templates/transactional-defaults.js';
import { inventoryPromptTools } from './prompt-tools.js';
import { createInventoryProductVisibility } from './services/admin-product-visibility.js';
import { registerWarehouseCountryReferences } from './services/warehouse-country-reference.js';
import { registerInventoryAuditReferences } from './services/audit-references.js';
import { AvailabilityNotification } from './entities/availability-notification.entity.js';
import { InventoryThreshold } from './entities/inventory-threshold.entity.js';
import { ProductWarehouseLowStockThreshold } from './entities/product-warehouse-low-stock-threshold.entity.js';
import { StockAllocation } from './entities/stock-allocation.entity.js';
import { PerVariantProduct } from './entities/product-stock-mode.entity.js';
import { StockLevel } from './entities/stock-level.entity.js';
import { WarehouseChannelAssignment } from './entities/warehouse-channel-assignment.entity.js';
import { Warehouse } from './entities/warehouse.entity.js';
import { StockSync } from './entities/stock-sync.entity.js';
import { StockSyncItem } from './entities/stock-sync-item.entity.js';
import { StockSyncSource } from './entities/stock-sync-source.entity.js';
import { RETIRED_VARIANTS_REASON, retireAllDeletedVariants, retireDeletedVariants } from './services/retired-variants.js';

/**
 * `inventory` — three capabilities the test harness never had (feature 072,
 * wave 3, T129).
 *
 * Production passed `eventBus`, `channelResolver` and `settingsService`; the
 * harness passed none of the three, and each is guarded by an `if` inside the
 * factory. So in every test run the availability worker never attached, the
 * threshold-settings mirror never ran, and a storefront stock read never scoped
 * its candidate warehouses to the caller's channel binding. Three behaviours
 * this module exists to have, exercised by nothing — and no test could have
 * noticed, because the shape that omits them is the shape the tests compose.
 *
 * All three are unconditional now, which is the point of the conversion rather
 * than a side effect of it: a module that reads the event bus reads it in every
 * composition, and the subscription goes through `ctx.subscribe` so it stops
 * when the module does.
 *
 * `dictionaryValidator` was optional and **passed by neither root**, so
 * warehouse country codes have never been validated against the dictionary
 * registry. It is a declared dependency now — the same finding `sales_channels`
 * produced in T110, in a second module.
 *
 * `templateEmail` stays contributed: it is built over `transactional_emails`'
 * late-announced sender, an adapter a root builds across a boundary this module
 * must not reach through.
 */

/** What `inventory` resolves from the container, and the names it owns. */
export interface InventoryCradle {
  readonly emFactory: () => EntityManager;
  readonly eventBus: EventBus;
  /**
   * D-74 — the bulk stock import is one Command and one audit row per run; and
   * since issue #2474 so is every warehouse, channel assignment, stock level and
   * CSV import write of the admin screens.
   */
  readonly commandBus: CommandBus;
  /** The kernel's audit log, read by the settlement of sent orders (issue #3898). */
  readonly auditLogService: AuditPort;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireCustomer: InventoryModuleOptions['requireCustomer'];
  readonly customerContextResolver: InventoryModuleOptions['resolveCustomerContext'];
  readonly settingsReadPort: SettingsReadPort;
  readonly salesChannelResolutionPort: SalesChannelResolutionPort;
  readonly settingsChannelResolver: () => Promise<string | null>;
  readonly dictionaryValidator: DictionaryValidator;
  /**
   * `transactional_emails`' shared template adapter (T120). It used to be
   * `inventoryTemplateEmail`, built by each root from a helper `organizations`
   * owned and passed down — one converted module's helper reaching another
   * through the composition root.
   */
  readonly templateEmailPort: NonNullable<InventoryModuleOptions['templateEmail']>;
  /** Whose warehouses the shop's stock figure counts (T138, issue #3840). */
  readonly customerOrganizationIdResolver: (req: FastifyRequest) => string | null;
  readonly inventoryStockReadPort: InventoryStockReadPort;
  /** Spec 202 (T052) — the acting administrator of an admin request. */
  readonly adminContextResolver: (request: FastifyRequest) => { adminUserId: string };
  readonly inventory: ReturnType<typeof inventoryModule>;
  /** The connection the host offers module queues; none in a composition without them. */
  readonly moduleQueueRedis: Redis | undefined;
  readonly processRunsWorkers: boolean;
  readonly stockImportNoticesQueue: ReturnType<typeof createStockImportNoticesQueue>;
  readonly stockImportNotifier: StockImportNotifier;
  /**
   * Owned by `prompt_actions`: the assistant's tool catalogue. An ungated
   * registration this module pushes into once, from a boot hook — declared as a
   * `contributes-to` edge rather than a dependency (D-44).
   */
  readonly promptActionToolRegistry: PromptActionToolRegistryPort;
  /**
   * Availability bands for a set of products, scoped to the warehouses the
   * caller's sales channel is bound to (T143a).
   *
   * `catalog`'s external namespace and `product_feeds` both need exactly this,
   * and both got it from a root that built a **second** `StockLevelService` and
   * `WarehouseChannelService` — while this module built its own pair inside its
   * plugin — then spelled the same two-step lookup twice. The two-step is the
   * port: a caller has a channel, not a warehouse list.
   *
   * The root's copies were also ungated. They kept answering with `inventory`
   * switched off, because only a module's own registration goes through
   * `providePort`.
   *
   * The shape was written out inline here and again in each root's local type,
   * and the `providePort` call carried **no type argument**, so nothing
   * compared the registration to anything and a consumer had no name to import.
   * `specs/110-instance-repository/` T118c published it as
   * {@link InventoryAvailabilityPort}, when `product_feeds` stopped reaching it
   * through a composition root and `check:port-shape`'s third signal — a module
   * resolving a container name no contract publishes — became what stood in the
   * way.
   */
  readonly inventoryAvailabilityPort: InventoryAvailabilityPort;
  /**
   * Owned by `api_keys`: the gate on `/api/v1/external/inventory/stock-syncs`
   * (`specs/219-erp-stock-sync/`). Declared `refuses-without` in the manifest,
   * so it is resolved per request and never probed: with `api_keys` off the
   * resolution throws and the route answers 503 `MODULE_DISABLED` (FR-024).
   */
  readonly requireApiKey: (
    scope: string,
  ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({ inventoryCustomerErasure: ctx.asFunction(registerCustomerErasure(ctx)).singleton() });

  // Spec 202 (T052) — `product_visibility_rules` is `degrades-without`: presence is decided here,
  // in front of the port; absent, the stock lists and the set-stock tool read with the system scope.
  const productVisibilityPort = lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort');
  const productVisibility = createInventoryProductVisibility({
    isPresent: () => effectiveState.isPresent('product_visibility_rules'),
    port: () => productVisibilityPort,
  });

  // `specs/192-organization-merge/` T051 — this module's part of an
  // Organization merge, under the key its manifest declares.
  const mergeDeps = (): AvailabilityNotificationMergeParticipantDeps => ctx.cradle<AvailabilityNotificationMergeParticipantDeps>();
  ctx.merge.participate(
    'organization',
    'availability-notifications',
    new AvailabilityNotificationOrganizationMergeParticipant({
      emFactory: () => mergeDeps().emFactory(),
      commandBus: { run: (command) => mergeDeps().commandBus.run(command) },
    }),
  );

  const sendImportNotices = (notices: StockImportNotices): Promise<unknown[]> => {
    const { availabilityWorker, lowStockAlertService } = ctx.cradle<InventoryCradle>().inventory.handle;
    return deliverStockImportNotices({ availability: availabilityWorker, lowStock: lowStockAlertService }, notices);
  };

  ctx.di.register({
    inventory: ctx
      .asFunction(({ emFactory, eventBus, commandBus }: InventoryCradle) =>
        inventoryModule({
          emFactory,
          eventBus,
          commandBus,
          stockImportNotifier: {
            announce: (...told) => ctx.cradle<InventoryCradle>().stockImportNotifier.announce(...told),
            announceProducts: (...told) => ctx.cradle<InventoryCradle>().stockImportNotifier.announceProducts(...told),
          },
          settingsService: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
          channelResolver: lazyPort<SalesChannelResolutionPort>(
            ctx,
            'salesChannelResolutionPort',
          ),
          dictionaryValidator: lazyPort<DictionaryValidator>(ctx, 'dictionaryValidator'),
          // Feature 075, Phase C — the four reads and one write this module used
          // to take by importing `catalog`'s, `customer_accounts`' and `email`'s
          // files. Every one of them kept answering with its owner switched off.
          catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
          catalogCategories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
          catalogCategoryCommands: lazyPort<CatalogCategoryCommandPort>(
            ctx,
            'catalogCategoryCommandPort',
          ),
          customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
          // Issue #259 / feature 163 — the availability gate on the notify-me
          // seam and the stock figure: `catalog`'s answer at the request's
          // (channel, language), membership included. `catalog` is a declared
          // dependency.
          catalogAvailability: lazyPort<CatalogProductAvailabilityPort>(
            ctx,
            'catalogProductAvailabilityPort',
          ),
          mailer: lazyPort<EmailMailerPort>(ctx, 'emailMailer'),
          // Issue #2581 — the low-stock alert's fallback text from this module's
          // bundle. Resolved per call, so the gate stays live; `_i18n` is a
          // declared dependency.
          translate: (key, language, params) =>
            lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate('inventory', key, language, params),
          requireAdmin: deferRequireAdmin(() => ctx.cradle<InventoryCradle>().requireAdmin),
          requireCustomer: (req, reply) =>
            ctx.cradle<InventoryCradle>().requireCustomer(req, reply),
          resolveCustomerContext: (req: FastifyRequest) =>
            ctx.cradle<InventoryCradle>().customerContextResolver(req),
          resolveSystemDefaultChannelId: () =>
            ctx.cradle<InventoryCradle>().settingsChannelResolver(),
          productVisibility,
          resolveAdminUserId: (req: FastifyRequest) => ctx.cradle<InventoryCradle>().adminContextResolver(req).adminUserId,
          templateEmail: {
            trySend: (input: Parameters<
              NonNullable<InventoryModuleOptions['templateEmail']>['trySend']
            >[0]) => ctx.cradle<InventoryCradle>().templateEmailPort.trySend(input),
          },
          // `specs/219-erp-stock-sync/` FR-016 — `orders` is a declared dependency.
          orderReferences: lazyPort<OrderExternalReferencePort>(ctx, 'orderExternalReferencePort'),
          // Issue #3841 — `orders` is a declared dependency; no `catch` around it (a refusal answers 503).
          orderReads: lazyPort<OrderReadPort>(ctx, 'orderReadPort'),
          // FR-020, FR-024 — `api_keys`' gate, resolved per request: the
          // manifest declares it `refuses-without`, so with `api_keys` off the
          // resolution throws and the stock synchronisation answers 503. Not
          // probed, unlike `catalog`'s `degrades-without` gate: a full stock
          // push refused with 401 would read to an ERP as a revoked key.
          requireApiKey:
            (scope: string) =>
            async (request: FastifyRequest, reply: FastifyReply): Promise<void> =>
              ctx.cradle<InventoryCradle>().requireApiKey(scope)(request, reply),
          orderWarehouses: (salesChannelId, organizationId) =>
            ctx.cradle<InventoryCradle>().inventoryStockReadPort.listOrderWarehouses(salesChannelId, organizationId),
          listOrderWarehouses: (req: FastifyRequest, salesChannelId: string) => {
            const cradle = ctx.cradle<InventoryCradle>();
            return cradle.inventoryStockReadPort.listOrderWarehouses(
              salesChannelId,
              cradle.customerOrganizationIdResolver(req),
            );
          },
        }),
      )
      .singleton(),
    // Issue #3589 — the messages of a stock file, and the queue they wait in.
    stockImportNoticesQueue: ctx
      .asFunction(({ moduleQueueRedis }: InventoryCradle) => createStockImportNoticesQueue(moduleQueueRedis))
      .singleton(),
    stockImportNotifier: ctx
      .asFunction(
        ({ emFactory, stockImportNoticesQueue }: InventoryCradle) =>
          new StockImportNotifier({ emFactory, queue: stockImportNoticesQueue, sendNotices: sendImportNotices, log: ctx.log }),
      )
      .singleton(),
  });

  /**
   * Feature 075, Phase P — the stock read model.
   *
   * `orders` assembles candidate warehouses for a line from three of this
   * module's tables today, inside its own transaction, reaching them through a
   * **dynamic** import. `candidatesFor` is that assembly, on this side of the
   * boundary; the three list methods beside it are the transcriptions
   * `import_export` and the dev seed need.
   */
  ctx.di.providePort<InventoryStockReadPort>(
    'inventoryStockReadPort',
    ctx
      .asFunction(
        ({ emFactory }: InventoryCradle) =>
          new InventoryStockReadService(
            emFactory,
            lazyPort<OrganizationRestrictionPort>(ctx, 'organizationRestrictionPort'),
          ),
      )
      .singleton(),
  );

  /**
   * D-94.4 — the warehouse-picking policy, published.
   *
   * `orders` reached both functions through `await import(
   * '../../inventory/services/…')` inside the placement method body. They are
   * pure over their arguments, so nothing here reads a table and nothing takes
   * an `EntityManager`; what the port buys is that the policy is asked of its
   * owner rather than re-implemented by whoever edits the import next.
   *
   * A separate port from `inventoryStockReadPort` on purpose: a read port that
   * also decides policy makes its own name a lie.
   *
   * The gate `providePort` wraps this in is real but never reached from
   * placement: `orders` declares this name `degrades-without` and asks
   * `effectiveState.isPresent('inventory')` before the reservation block, so
   * with this module off there is no plan to compute rather than a 503 in the
   * middle of one.
   */
  ctx.di.providePort<InventoryFulfilmentPlanningPort>(
    'inventoryFulfilmentPlanningPort',
    ctx
      .asFunction((): InventoryFulfilmentPlanningPort => ({
        resolveEffectiveStrategy: resolveEffectiveFulfilmentStrategy,
        planAllocations: resolveAllocations,
      }))
      .singleton(),
  );

  /**
   * Feature 080, T048 / D-169 — the stock reservation, published.
   *
   * `orders` reached this module's `StockLevel` and `StockAllocation` classes
   * for it, statically for the reservation and through an `await import()` for
   * the release, and wrote both tables itself: the `FOR UPDATE` read, the
   * `reserved` increment, the allocation insert and the release loop. D-168
   * leaves a packaged `inventory` no entity class for a stranger to name, so
   * the reach had to go before this module moves; the transaction it runs in
   * did not change, and `stock_allocations_order_item_fk` is untouched.
   *
   * A third `inventory` name rather than a widening of either port above, and
   * the three differ in exactly which transaction they run in:
   * `inventoryStockReadPort` reads on this module's own `EntityManager`,
   * `inventoryFulfilmentPlanningPort` opens none at all — it is pure over its
   * arguments — and this one takes placement's, because the
   * `PESSIMISTIC_WRITE` has to be held until the order commits and the
   * allocation rows cannot exist before their order items do.
   *
   * The gate `providePort` wraps this in is real but never reached from
   * placement, for the same reason `inventoryFulfilmentPlanningPort`'s is not:
   * `orders` declares this name `degrades-without` and asks
   * `effectiveState.isPresent('inventory')` before the reservation block and
   * before the cancellation release, so with this module off nothing is
   * reserved and nothing is released — rather than a 503 in the middle of a
   * placement.
   */
  ctx.di.providePort<InventoryReservationApplyPort>(
    'inventoryReservationApplyPort',
    // Issue #3841 — the bus a consumption announces its on-hand changes on, after its caller's
    // commit; issue #377 — who waits for a product a release lets an order take again.
    ctx
      .asFunction(
        ({ eventBus, stockImportNotifier, auditLogService }: InventoryCradle) =>
          new InventoryReservationApplyService({
            eventBus,
            announceProducts: (productIds) => stockImportNotifier.announceProducts(productIds),
            // Issue #3898 — the count writes a settlement of sent orders weighs, read through the kernel's port.
            audit: auditLogService,
            // Issue #3898 — a finished settlement's one digest.
            lowStockDigest: (runId, changes) => ctx.cradle<InventoryCradle>().inventory.handle.lowStockAlertService.sendDigest(runId, changes),
          }),
      )
      .singleton(),
  );

  /**
   * D-74 — the bulk stock import. `import_export` wrote `stock_levels` from its
   * own transaction, with no Command, no audit row and the seeded warehouse id
   * pasted in as a literal; all three come back here, where the rows live.
   *
   * `catalogProductReadPort` is resolved lazily and per call: a spreadsheet
   * addresses a product by SKU, and this module already declares `catalog`.
   */
  ctx.di.providePort<InventoryStockImportPort>(
    'inventoryStockImportPort',
    ctx
      .asFunction(
        ({ commandBus, stockImportNotifier, emFactory }: InventoryCradle) =>
          new InventoryStockImportService(
            commandBus,
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            emFactory,
            ctx.log,
            stockImportNotifier,
          ),
      )
      .singleton(),
  );

  /**
   * Issue #185 — the per-warehouse threshold copy, published.
   *
   * `catalog`'s product duplication wrote these rows itself, with an
   * `insert … select` naming this module's table. It named no import specifier,
   * so `check:module-boundary`'s specifier pass could not see it; it asked no
   * gate, so it kept writing with this module switched off; and it left no
   * audit row here, so the rows arrived with nothing on this side having decided
   * they should. The port is the whole remedy: one Command, one audit row, and
   * the gate `providePort` wraps it in.
   *
   * `catalog` declares this name `degrades-without` and decides presence in
   * front of the gate, so the duplication itself never meets a 503 — see the
   * contract's note on why the copy owns its own transaction.
   */
  ctx.di.providePort<InventoryProductThresholdWritePort>(
    'inventoryProductThresholdWritePort',
    ctx
      .asFunction(
        ({ commandBus }: InventoryCradle) =>
          new InventoryProductThresholdWriteService(commandBus),
      )
      .singleton(),
  );

  ctx.di.providePort<InventoryAvailabilityPort>(
    'inventoryAvailabilityPort',
    ctx
      .asFunction(({ emFactory, commandBus }: InventoryCradle) => {
        const stockRead = lazyPort<InventoryStockReadPort>(ctx, 'inventoryStockReadPort');
        const settings = lazyPort<SettingsReadPort>(ctx, 'settingsReadPort');
        const warehousesOf = async (channelId: string, organizationId: string | null = null): Promise<string[]> =>
          (await stockRead.listOrderWarehouses(channelId, organizationId)).map(({ warehouseId }) => warehouseId);
        const stockLevels = new StockLevelService(
          emFactory,
          lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
          lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
          commandBus,
        );
        return {
          async resolveAvailabilityBands(productIds: string[], salesChannelId: string, organizationId?: string | null) {
            return stockLevels.resolveAvailabilityBands(
              productIds,
              await warehousesOf(salesChannelId, organizationId),
              await readAllowNegativeStock(settings, salesChannelId),
            );
          },
          async resolveVariantAvailability(
            variants: ReadonlyArray<{ productId: string; variantId: string }>,
            salesChannelId: string,
          ) {
            return stockLevels.resolveVariantAvailability(
              variants,
              await warehousesOf(salesChannelId),
              await readAllowNegativeStock(settings, salesChannelId),
            );
          },
        };
      })
      .singleton(),
  );

  // The one reader of what a shopper can order: the basket, the checkout, quick order, saved lists
  // and ordering again ask it. Consumers decide this module's presence in front of the port.
  ctx.di.providePort<InventoryOrderabilityPort>(
    'inventoryOrderabilityPort',
    ctx
      .asFunction(
        ({ emFactory }: InventoryCradle) =>
          new LineOrderabilityService(
            emFactory,
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            new InventoryStockReadService(
              emFactory,
              lazyPort<OrganizationRestrictionPort>(ctx, 'organizationRestrictionPort'),
            ),
            lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
          ),
      )
      .singleton(),
  );

  /**
   * The three reactors this module owns (issue #107).
   *
   * All three were bare `eventBus.on` calls inside the plugin body, so a
   * switched-off `inventory` still sent back-in-stock mail, still sent low-stock
   * alerts and still wrote the mirrored threshold row — three writes on a module
   * an operator believed was absent. `ctx.subscribe` puts each behind
   * `subscribeForModule`, which reads the effective state per event.
   *
   * The threshold mirror re-reads the changed setting, and reads the value that
   * was just written: `SettingsAdminService` drops the settings cache at the
   * write seam and awaits the drop before it emits (issue #45). This used to
   * depend on the kernel's invalidator being registered ahead of this handler —
   * true, but only by composition order, which nothing preserved.
   */
  const handle = (): ReturnType<typeof inventoryModule>['handle'] =>
    ctx.cradle<InventoryCradle>().inventory.handle;

  ctx.subscribe('inventory.adjusted.v1', async (payload) => {
    await handle().availabilityWorker.handleAdjusted(payload as AdjustedPayload);
  });

  ctx.subscribe('inventory.adjusted.v1', async (payload) => {
    await handle().lowStockAlertService.handleAdjusted(payload as AdjustedPayload);
  });

  ctx.subscribe('inventory.product_stock_split.v1', async (payload) => {
    await handle().availabilityWorker.tellWhoCanOrder((payload as { productId: string }).productId);
    await handle().lowStockAlertService.handleProductStockModeChanged(payload as { productId: string; cumulativeBefore: number });
  });

  ctx.subscribe('inventory.product_stock_shared.v1', async (payload) => {
    await handle().availabilityWorker.tellWhoCanOrder((payload as { productId: string }).productId);
    await handle().lowStockAlertService.handleProductStockModeChanged(payload as { productId: string; cumulativeBefore: number });
  });

  /**
   * Issue #3558 — a deleted variant's stock counts nowhere. `catalog` says that a product's
   * variants changed, not which: the ones it still has are asked for, so an event that was lost is
   * made good by the next.
   */
  ctx.subscribe('product.updated.v1', async (payload) => {
    const { productId, changedFields } = payload as { productId: string; changedFields?: readonly string[] };
    if (!changedFields?.includes('variants')) return;
    const { emFactory } = ctx.cradle<InventoryCradle>();
    await retireDeletedVariants(emFactory, lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'), [productId]);
  });

  /**
   * The variants deleted while this module was off: nobody heard the event above. Asked at boot and
   * whenever this process sees the module switched on; not on `module.activation.changed`, which
   * this module's own subscriber would still be gated for.
   */
  let stopWatchingPresence: () => void = () => undefined;
  let catchingUp: Promise<void> = Promise.resolve();
  ctx.onBoot(async () => {
    const catchUp = async (): Promise<void> => {
      try {
        const { emFactory } = ctx.cradle<InventoryCradle>();
        await retireAllDeletedVariants(emFactory, lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'));
      } catch (err) {
        ctx.log.error(
          { module: 'inventory', event: 'inventory.retired_variants.catch_up_failed', err },
          'inventory: the stock of variants deleted while the module was off still counts; the next start tries again',
        );
      }
    };
    let present = effectiveState.isPresent('inventory');
    stopWatchingPresence = effectiveState.onPresenceInstalled(() => {
      const before = present;
      present = effectiveState.isPresent('inventory');
      // Not a start: whatever refreshed the presence has no system scope, so this opens one.
      if (present && !before) catchingUp = withSystemScope(RETIRED_VARIANTS_REASON, catchUp);
    });
    if (!effectiveState.isPresent('inventory')) return;
    // Beside the boot, not before it: a start must not wait for a scan of the stock table. It runs
    // in the system scope of `onBoot`; one of its own would be an audit row at every process start.
    catchingUp = catchUp();
  });

  ctx.subscribe('settings.value_changed', async (payload) => {
    await handle().thresholdSettingsMirror?.onSettingChanged(
      payload as SettingsValueChangedPayload,
    );
  });

  ctx.routes(async (app) => {
    const cradle = ctx.cradle<InventoryCradle>();
    await cradle.inventory.plugin(app);
    startStockImportNotices({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      deliver: sendImportNotices,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
    });
    app.addHook('onClose', async () => {
      await cradle.stockImportNotifier.settled();
      await cradle.stockImportNoticesQueue.close();
      stopWatchingPresence();
      await catchingUp;
    });
  });

  /**
   * Migration 030 seeds the Default warehouse and tries to bind it to every
   * channel, but it runs *before* the default-channel reconciler creates the
   * system channel at boot. This catches up at runtime so a channel is never
   * seen without at least one warehouse assignment (feature 026 US3).
   *
   * It ran from `composition.ts` until T143a — which meant it ran with this
   * module switched off, and did not run in the harness at all
   * (`harness-parity` carried it as a production-only construct). As a boot
   * hook it does neither.
   */
  ctx.onBoot(async () => {
    // Presence is decided here — first, and outside anything that could catch it
    // (issue #146, D-68). The reconciler creates a
    // `warehouse_channel_assignments` row per sales channel, so with the module
    // switched off it wrote this module's tables at every boot. A boot hook has
    // no caller to answer, so the question is asked rather than thrown:
    // `runBootHooks` re-throws as `ModuleCompositionError`, which `index.ts`
    // turns into `process.exit(1)`.
    //
    // The consequence of returning: a sales channel created while `inventory` is
    // off gets its default warehouse assignment at the **next boot** rather than
    // at reactivation. That is acceptable because the reconcile is idempotent
    // and every read of those rows is gated anyway. If it stops being
    // acceptable, the repair is to drive the reconcile from the activation
    // event — not to un-probe this hook.
    if (!effectiveState.isPresent('inventory')) return;
    await new WarehouseChannelReconciler(ctx.cradle<InventoryCradle>().emFactory()).run();
  });

  /**
   * The default subject and content for the transactional emails this
   * module declares in its manifest (T143a).
   *
   * These were fourteen `emailDefaultsRegistry.register(...)` calls in
   * `composition.ts`, each importing a template constant out of the module that
   * owns it — a root reaching into seven modules to hand their own content to
   * an eighth. Each module registers its own now.
   *
   * `ctx.onBoot` rather than a registration: the registry is *read* once, by
   * `transactional_emails`' boot reconciler inside its plugin body. Boot hooks
   * run during composition and plugin bodies only when the Fastify app is
   * built, so this always lands first — by construction, not by ordering luck.
   */
  ctx.onBoot(async () => {
    const defaults = lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort');
    defaults.register('low_stock_alert', LOW_STOCK_ALERT_DEFAULT, 'inventory');
    defaults.register('low_stock_digest', LOW_STOCK_DIGEST_DEFAULT, 'inventory');
    defaults.register('stock_sync_variants', STOCK_SYNC_VARIANTS_DEFAULT, 'inventory');
    defaults.register('availability_back_in_stock', AVAILABILITY_BACK_IN_STOCK_DEFAULT, 'inventory');
  });

  /** Issue #3920 — `defined_order` is not saved without its list of warehouses. */
  ctx.onBoot(() => {
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createDefinedOrderValidator(lazyPort<SettingsReadPort>(ctx, 'settingsReadPort')),
    );
  });

  /**
   * The assistant tools this module contributes (D-44).
   *
   * Both roots built the warehouse resolver and the `set_stock_level` mutation
   * from this module's own services and pushed them into `prompt_actions`'
   * registry, because pushing from here would have made `prompt_actions` a
   * declared dependency — and that declaration is what would have made an
   * optional assistant undeactivatable while `inventory` is present.
   * `nonBindingDependencies` declares the edge without that claim.
   *
   * A push, not a pull. The registry is a plain registration, so this resolves
   * no gate, and the host drops every tool whose recorded owner is not
   * effectively present.
   */
  ctx.onBoot(() => {
    const cradle = ctx.cradle<InventoryCradle>();
    const registry = cradle.promptActionToolRegistry;
    for (const tool of inventoryPromptTools({
      emFactory: cradle.emFactory,
      catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
      catalogCategories: lazyPort<CatalogCategoryReadPort>(ctx, 'catalogCategoryReadPort'),
      // Resolved per run, as the merge participant's is: a boot hook builds the
      // tools, and nothing is written until an operator confirms one.
      commandBus: { run: (command) => ctx.cradle<InventoryCradle>().commandBus.run(command) },
      productVisibility,
    })) {
      registry.register(tool);
    }
  });

  /**
   * This module's rows carry a country code, so it answers "who still points at
   * this country?" about its own tables (feature 077, D-87), where the owner used
   * to count them with SQL naming this module's tables.
   *
   * A **contribution** hook: it pushes an inert descriptor into `countryReferenceRegistry`,
   * an ungated registry, and carries no presence probe (D-62/D-68). Probing
   * would be wrong in the dangerous direction — a switched-off module still owns
   * the rows, so its country must still refuse the delete, which is the
   * enumeration policy the registry states.
   */
  ctx.onBoot(() => {
    registerWarehouseCountryReferences(
      lazyPort<DictionaryReferenceRegistryPort>(ctx, 'countryReferenceRegistry'),
      ctx.cradle<InventoryCradle>().emFactory,
    );
  });

  /**
   * What an audit row about a warehouse is called, and where the admin app shows it
   * (feature 075, D-87 drain).
   *
   * `audit_logs` used to answer both by hand — one SQL statement naming this
   * module's table, and this module's admin route spelled into its own switch.
   * A read port would have been the wrong repair: `audit_logs` is a
   * cross-cutting reader, and five ports into it would be five edges pointing
   * from the record towards the things it records. One of the five contributors
   * (`inventory`) is switchable, and `audit_logs` is `nonDeactivatable`, so that
   * edge would also have taken the operator's switch away. A push costs nothing
   * and reads the same for all five.
   *
   * A **contribution** hook: it pushes an inert resolver into
   * `auditReferenceRegistry`, an ungated registry, and carries no presence probe
   * (D-67/D-68). The registry's own enumeration policy is what drops this entry
   * while the module is absent — probing here would make the drop survive a
   * reactivation until the next restart.
   */
  ctx.onBoot(() => {
    registerInventoryAuditReferences(
      lazyPort<AuditReferenceRegistryPort>(ctx, 'auditReferenceRegistry'),
      ctx.cradle<InventoryCradle>().emFactory,
    );
  });
}

/**
 * The module's persisted entity classes, on the `./backend` subpath, as one
 * array and **no named class export** (D-168).
 *
 * This is the shape the platform reads when the package is *installed*: the
 * boot-time loader (`src/packages/package-runtime.ts`, `exported['entities']`)
 * and the static declaration reader (`scripts/lib/package-declarations.ts`),
 * which is the third source of `check:module-boundary`'s `table->owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 *
 * The order is the one `db/entities-registry.generated.ts` declared before this
 * module became a package, so the registered set is the same list in the same
 * sequence.
 */
export const entities = [
  AvailabilityNotification,
  InventoryThreshold,
  ProductWarehouseLowStockThreshold,
  StockAllocation,
  StockLevel,
  WarehouseChannelAssignment,
  Warehouse,
  PerVariantProduct,
  StockSync,
  StockSyncItem,
  StockSyncSource,
];

/**
 * The warehouse↔channel reconciler and this module's system warehouse id,
 * published **by name** on `./backend`.
 *
 * The host's demo composition runs the reconciler, and a host program is
 * composed against this package's `dist` while the ORM is registered from the
 * same `entities` array above — so a filesystem path into this file's source
 * would evaluate `warehouse.entity.ts` a second time and the reconciler would
 * `em.create` a `WarehouseChannelAssignment` class the ORM has never heard of
 * (D-160.6.1). D-168 bars an entity class from leaving by this door; a service
 * and a constant are not entities, and `price_lists`' `seedDemoPriceBooks` /
 * `DEMO_PRICE_BOOKS` pair is a second instance of exactly this shape.
 */
export { WarehouseChannelReconciler } from './services/warehouse-channel-reconciler.js';
export { DEFAULT_WAREHOUSE_ID } from './entities/warehouse.entity.js';
