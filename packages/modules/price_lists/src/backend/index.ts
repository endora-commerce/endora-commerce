import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type {
  AdminUserReadPort,
  ChannelMemberEntityType,
  BuyerLinePricePort,
  CatalogAttributeReadPort,
  CatalogCategoryReadPort,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CatalogueReferencePricePort,
  CustomerAccountReadPort,
  CustomerGroupReadPort,
  OrganizationDetailsPort,
  PriceBookRowWritePort,
  PriceBookWritePort,
  PriceListReadPort,
  ProductDisplayModePort,
  DictionaryReferenceRegistryPort,
  SalesRepAssignmentPort,
} from '@endora-commerce/contracts';
import { CATALOGUE_PRICES_CHANGED_EVENT, type CataloguePricesChangedEvent } from '@endora-commerce/contracts';
import type { EventBus } from '@endora-commerce/platform/events';
import { randomUUID } from 'node:crypto';
import {
  CatalogueReferencePriceService,
  advanceCatalogueChangeWatermark,
} from './services/catalogue-reference-price.js';
import { cataloguePricesChangeOf } from './services/catalogue-prices-changed.js';
import type { SalesChannelMembershipPort, SettingsReadPort } from '@endora-commerce/platform/kernel';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { PRICING_SETTING_CODES, type AuditReferenceRegistryPort, type SettingsAdminPort } from '@endora-commerce/contracts';
import {
  effectiveState,
  lazyPort,
  deferRequireAdmin,
} from '@endora-commerce/platform/kernel';
import type { AdminProductVisibilityPort } from '@endora-commerce/contracts';
import { createPriceBookProductVisibility } from './services/admin-product-visibility.js';
import { registerPriceListAuditReferences } from './services/audit-references.js';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import { priceListsModule, type PriceListsModuleOptions } from './plugin.js';
import { DEFAULT_PRICING_CACHE_TTL_MS } from './services/pricing-cache.js';
import type { Redis } from 'ioredis';
import {
  createPriceSurfaceProducer,
  startPriceSurfaceWorker,
  type PriceSurfaceProducer,
} from './workers/price-surface-worker.js';
import {
  createTableMaintenanceProducer,
  startTableMaintenanceWorker,
  type TableMaintenanceProducer,
} from './workers/table-maintenance-worker.js';
import type {
  PricingGenerationPublisher,
  PricingGenerationSubscriber,
} from './services/pricing-generation.js';
import type { SurfaceChange } from './services/surface-change.js';
import { PriceListReadService } from './services/price-list-read-port.js';
import { createPriceBookWritePort } from './services/price-book-write-port.js';
import { createPriceBookRowWritePort } from './services/price-book-row-write-port.js';
import type { PricingServiceContract } from './services/pricing-service.interface.js';
import { registerPriceListCurrencyReferences } from './services/price-list-currency-reference.js';
import { PriceDisplayModeOverride } from './entities/price-display-mode-override.entity.js';
import { PriceListMatrixEntry } from './entities/price-list-matrix-entry.entity.js';
import { PriceListProductLine } from './entities/price-list-product-line.entity.js';
import { PriceList } from './entities/price-list.entity.js';
import { PriceListAudienceMember } from './entities/price-list-audience-member.entity.js';
import { PriceListPrecedence } from './entities/price-list-precedence.entity.js';
import { PriceProfile } from './entities/price-profile.entity.js';
import { PriceProfilePrice } from './entities/price-profile-price.entity.js';
import { PriceProfileStaleProduct } from './entities/price-profile-stale-product.entity.js';
import { PriceListValueChange } from './entities/price-list-value-change.entity.js';
import { PriceListRowValueChange } from './entities/price-list-row-value-change.entity.js';
import {
  PRICE_LISTS_MERGE_PARTICIPATION_KEY,
  PriceListOrganizationMergeParticipant,
} from './merge/organization-merge-participant.js';

/**
 * `price_lists` — the decoration proof target (feature 072, wave 3, T127).
 *
 * It is still that, and it no longer knows it. `decoratePricingService` was a
 * contribution point this module owned and defaulted absent, which a
 * composition root filled from a file under `apps/<deployment>/decorations/`.
 * That seam is retired: a deployment overrides a service from its own overlay
 * module with `ctx.di.decorate('pricingService', …)` (D-103), which wraps the
 * **registration** below rather than an argument to the engine factory. D-28's
 * argument is unchanged and is now the container's to keep — a client override
 * receives the core implementation and delegates to it — and the module is out
 * of the loop entirely, which is the property the contribution point could not
 * have: overriding a second service costs this module nothing, where the
 * contribution point cost one field here and one `composition.ts` edit each.
 *
 * Two options are root-supplied rather than env-derived, and for the reason
 * that has now bitten four conversions: the test harness genuinely differs.
 * `enableStatusSweeper` is off there because a wall-clock interval per test
 * file writes to the database at random moments, and `pricingCacheTtlMs` is 0
 * because a test writes a price and reads it back in the same breath. Neither
 * is a property of the module, and neither should be inferred from a missing
 * argument.
 *
 * **The TTL's default came home in T143a cluster 6.** `pricingCacheTtlMs` is a
 * contribution point, so it needs a default, and the default is this module's
 * `DEFAULT_PRICING_CACHE_TTL_MS` — which production was importing *out of this
 * module* to hand straight back to it. A root repeating a module's own constant
 * is a knob that can drift while looking like configuration: the harness's 0 is
 * a real composition decision and stays, and production now contributes
 * nothing, which is what "no opinion" should look like.
 *
 * `resolveOrgChain` becomes a real port read. It is `organizations`'
 * inheritance resolver, and its absence made feature 056 resolve flat — a
 * descendant never picked up an ancestor's org-named list. Both roots passed
 * it; the manifest now declares the dependency that was always there.
 *
 * The admin audit context stays contributed, because the two compositions
 * disagree on something real: production substitutes a zero UUID for a
 * non-admin caller and the harness substitutes its test admin. That is a
 * composition's answer to "who is acting", not the module's.
 */

/** This module's own signal: the category changes of a commit are collected (issue #3312). Nothing else may subscribe to it. */
const CATEGORY_UPDATES_COLLECTED_EVENT = 'price_lists.category_updates_collected.v1';

/** What `price_lists` resolves from the container, and the names it owns. */
export interface PriceListsCradle {
  readonly emFactory: () => EntityManager;
  /** The platform's acting-admin resolver (401 for a caller that is not an administrator). */
  readonly adminContextResolver: (request: FastifyRequest) => { adminUserId: string };
  /**
   * Feature 160 — the platform's channel-bridge registry, resolved by
   * container name (as `catalog` does): the shape is the narrow one this
   * module needs, and the registry is published on no barrel.
   */
  readonly salesChannelBridgeRegistry: {
    register(bridge: { entityType: ChannelMemberEntityType; table: string; entityIdColumn: string }): void;
  };
  /** D-287 P0 — publishes the pricing generation bump to every process. */
  readonly redis: PricingGenerationPublisher;
  /** The composition's one shared subscriber connection (see `custom_fields`). */
  readonly redisSubscriber: PricingGenerationSubscriber;
  readonly auditLogService: AuditPort;
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly organizationInheritancePort: {
    priceListOrgChain: (orgId: string) => Promise<readonly string[]>;
  };
  /**
   * Feature 075 Phase C — the neighbour reads this module made by importing
   * `catalog`'s and `organizations`' entities. Each is resolved lazily, so a
   * switched-off owner refuses at the call rather than at composition.
   */
  readonly catalogProductReadPort: CatalogProductReadPort;
  readonly catalogCategoryReadPort: CatalogCategoryReadPort;
  readonly organizationDetailsPort: OrganizationDetailsPort;
  /** Composition-specific: a wall-clock sweeper is wrong in a test harness. */
  readonly priceListsEnableStatusSweeper: boolean;
  /**
   * Contribution point, defaulted to this module's own `DEFAULT_PRICING_CACHE_TTL_MS`.
   * A composition overrides it where it means something: the harness sets 0, so
   * the LRU is off and a write is read back at once.
   */
  readonly priceListsPricingCacheTtlMs: number;
  /** Root-shaped: production and the harness name a non-admin caller differently. */
  readonly priceListsAdminAuditContext: NonNullable<
    PriceListsModuleOptions['resolveAdminAuditContext']
  >;
  readonly priceLists: ReturnType<typeof priceListsModule>;
  /** Feature 160 — the composition's queue connection, when it has one. */
  readonly moduleQueueRedis: Redis | undefined;
  /** Feature 160 — whether this process consumes queues (the API may not). */
  readonly processRunsWorkers: boolean;
  readonly priceListsSurfaceProducer: PriceSurfaceProducer;
  /** Issue #409 — the `price_lists.table-maintenance` producer; a recorder in a test that asks. */
  readonly priceListsTableMaintenance: TableMaintenanceProducer;
  readonly pricingService: PricingServiceContract;
  readonly priceListService: ReturnType<typeof priceListsModule>['handle']['priceListService'];
  /** Spec 202 (R-6) — `price_lists.catalogue_prices_changed` is announced on it. */
  readonly eventBus: EventBus;
}

export function registerModule(ctx: ModuleContext): void {
  // Spec 202 (T044) — resolved per call, never captured: its owner is deactivatable.
  const productVisibilityPort = lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort');
  ctx.di.register({
    // Contribution point, defaulted to the module's own constant (T143a). A
    // root that wants the shipped behaviour now writes nothing; the harness
    // overrides it in the root contribution slot — after `composeModules`,
    // before `runBootHooks()` — which is the order a contribution point needs:
    // earlier and this default overwrites the root, later and a boot hook has
    // already read this default.
    priceListsPricingCacheTtlMs: ctx
      .asFunction((): number => DEFAULT_PRICING_CACHE_TTL_MS)
      .singleton(),

    priceListsSurfaceProducer: ctx
      .asFunction(({ moduleQueueRedis }: PriceListsCradle) => createPriceSurfaceProducer(moduleQueueRedis))
      .singleton(),

    priceListsTableMaintenance: ctx
      .asFunction(({ moduleQueueRedis }: PriceListsCradle) =>
        createTableMaintenanceProducer({
          redis: moduleQueueRedis,
          onError: (err) => ctx.log.warn({ err }, 'price_lists: could not ask for the vacuum after a bulk write; autovacuum remains the fallback'),
        }),
      )
      .singleton(),

    priceLists: ctx
      .asFunction(
        ({
          emFactory,
          redis,
          commandBus,
          priceListsEnableStatusSweeper,
          priceListsPricingCacheTtlMs,
          priceListsSurfaceProducer,
          priceListsTableMaintenance,
        }: PriceListsCradle) =>
          priceListsModule({
            requestSurfaceRebuild: async () => {
              await priceListsSurfaceProducer.enqueue();
            },
            requestTableMaintenance: () => priceListsTableMaintenance.request(),
            // Spec 202 (R-6, TM-7 (5)) — once per bump, by the writer, after commit: move
            // the change watermark, then announce what moved, names only. A bump that moved
            // nothing a price is read from is not announced.
            announceCataloguePricesChanged: async (change) => {
              const described = cataloguePricesChangeOf(change);
              if (!described) return;
              await advanceCatalogueChangeWatermark(emFactory());
              const event: CataloguePricesChangedEvent = {
                eventId: randomUUID(),
                occurredAt: new Date().toISOString(),
                change: described,
              };
              ctx.cradle<PriceListsCradle>().eventBus.emit(CATALOGUE_PRICES_CHANGED_EVENT, event);
            },
            emFactory,
            commandBus,
            enableStatusSweeper: priceListsEnableStatusSweeper,
            pricingCacheTtlMs: priceListsPricingCacheTtlMs,
            pricingGenerationPublisher: redis,
            requireAdmin: deferRequireAdmin(() => ctx.cradle<PriceListsCradle>().requireAdmin),
            resolveAdminAuditContext: (req: FastifyRequest) =>
              ctx.cradle<PriceListsCradle>().priceListsAdminAuditContext(req),
            // Spec 202 (T044) — `product_visibility_rules` is `degrades-without`: presence is
            // decided here, in front of the port; absent, the grid reads with the system scope.
            productVisibility: createPriceBookProductVisibility({
              isPresent: () => effectiveState.isPresent('product_visibility_rules'),
              port: () => productVisibilityPort,
            }),
            resolveAdminUserId: (req: FastifyRequest) => ctx.cradle<PriceListsCradle>().adminContextResolver(req).adminUserId,
            resolveOrgChain: (orgId) =>
              ctx.cradle<PriceListsCradle>().organizationInheritancePort.priceListOrgChain(orgId),
            // Feature 075 Phase C. `lazyPort` rather than a cradle read: these
            // are handed to services this factory builds as a singleton, and a
            // captured gate keeps answering after its owner is switched off.
            targetReads: {
              catalogProductRead: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
              catalogCategoryRead: lazyPort<CatalogCategoryReadPort>(
                ctx,
                'catalogCategoryReadPort',
              ),
              organizationDetails: lazyPort<OrganizationDetailsPort>(
                ctx,
                'organizationDetailsPort',
              ),
              // Feature 076 (D-79). This module used to *publish* this port;
              // customer groups belong to the customer, so it reads it now.
              customerGroupRead: lazyPort<CustomerGroupReadPort>(ctx, 'customerGroupReadPort'),
              // Feature 148 — the price matrix's attribute selections read the
              // `isPriceRule` flag here. `catalog` is already a declared
              // dependency; the read fails closed like the other three.
              catalogAttributeRead: lazyPort<CatalogAttributeReadPort>(
                ctx,
                'catalogAttributeReadPort',
              ),
            },
            // Feature 163 — the storefront price probes answer only about a
            // product available at the request's (channel, language); the
            // owner, `catalog`, is a declared dependency.
            catalogAvailability: lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
            // Feature 076 (D-79) — the admin resolved-price probe's customer
            // read, which was the one entry in this module's ledger shard. It
            // fails closed, deliberately: refusing the probe is better than
            // pricing for a customer the platform will not identify.
            customerAccountRead: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            // Issue #470 stage 3 — the price-change history's actor names, as
            // Tasks resolves them. `admin_users` is a declared dependency.
            adminUserRead: lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort'),
            // Feature 146 (threat model T8, D-3M) — the probe answers a
            // non-platform admin only about organizations they may see.
            // `organizations` is already a declared dependency.
            salesRepScope: lazyPort<SalesRepAssignmentPort>(ctx, 'organizationSalesRepScopePort'),
            // Feature 160 — a price book's channel set is the registered
            // `price-list` bridge; the kernel's accessor reads and writes it.
            salesChannelMembership: lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            // Feature 160 (G8, G9) — `pricing.show_list_price`, this module's own
            // setting: read through the kernel's cached getter, written by the
            // settings module's admin port (a declared dependency) inside one
            // audited command.
            settingsRead: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
            settingsAdmin: lazyPort<SettingsAdminPort>(ctx, 'settingsAdminService'),
          }),
      )
      .singleton(),
  });

  ctx.di.providePort(
    'pricingService',
    ctx.asFunction(({ priceLists }: PriceListsCradle) => priceLists.handle.pricingService).singleton(),
  );
  ctx.di.providePort(
    'priceListService',
    ctx
      .asFunction(({ priceLists }: PriceListsCradle) => priceLists.handle.priceListService)
      .singleton(),
  );

  // ---------------------------------------------------------------------------
  // Feature 075, Phase P — the published surface.
  //
  // The two ports above hand out services built inside the plugin, and the
  // heaviest consumers do not want a service at all: `organizations` and
  // `product_feeds` read a price-list *row*. Both reached the entity class
  // before `priceListReadPort` existed.
  //
  // `customerGroupReadPort` used to be published here as well. It left with the
  // entity in feature 076 (D-79) — a customer group describes the customer, so
  // `customer_accounts` owns it and this module resolves it.
  //
  // `PricingServiceContract` used to be pinned to
  // `services/pricing-service.interface.ts` because it was the feature-057
  // decoration's contract gate: a deployment's `decorations/pricing-service.ts`
  // imported it, so `tsc` refused a wrapper that had stopped matching. That
  // seam is retired, and the gate went with it — an overlay module's
  // `ctx.di.decorate<T>` asserts `T`, so nothing compares the wrapper to this
  // interface. The type is free to move now. If the gate is wanted back, the
  // way to get it is to publish this interface on this module's `./ports`
  // subpath once it is a package and have the overlay name it there (D-171
  // makes a type-only `./ports` reach not a boundary reach) — not to
  // reintroduce a file seam.
  // ---------------------------------------------------------------------------

  // Feature 146 — "what does this buyer pay for each line, on this channel,
  // now", asked for many lines at once (`specs/146-quote-request-pricing-history/`
  // research R2). It is the admin resolved-price probe's own implementation, so
  // a quote's stored "price at request" and the probe's "current price" are one
  // question at two moments.
  //
  // **The port performs no authority check.** Its one caller, `quote_requests`,
  // passes the owner of a quote request it has already authorised; the
  // sales-representative scope belongs to the HTTP probe, which serves
  // arbitrary admin input (threat model T8).
  // Issue #236 — the display mode on its own, for a caller that has no list
  // price to read it from: `carts` refusing a product sold on request only
  // that no price list holds. The chain is `resolveDisplayMode`'s, the same the
  // storefront's display-mode route walks.
  ctx.di.providePort<ProductDisplayModePort>(
    'productDisplayModePort',
    ctx
      .asFunction(
        ({ priceLists }: PriceListsCradle): ProductDisplayModePort => ({
          resolveDisplayMode: (input) => priceLists.handle.priceListService.resolveDisplayMode(input),
        }),
      )
      .singleton(),
  );

  ctx.di.providePort<BuyerLinePricePort>(
    'buyerLinePricePort',
    ctx
      .asFunction(
        ({ priceLists }: PriceListsCradle): BuyerLinePricePort => ({
          resolveForBuyer: (query) => priceLists.handle.buyerLinePriceService.resolveForBuyer(query),
        }),
      )
      .singleton(),
  );

  /**
   * Container name: `catalogueReferencePricePort`. Owner: `price_lists`. Spec 202
   * (`specs/202-product-visibility-rules/` contracts/ports.md §3, research R-4) — the
   * catalogue price of a product in one currency over the fixed profile `[base book,
   * designated book]`, a designation's in-force state, the books a currency may designate
   * and the change watermark. A capability read port beside `pricingService`: it reads the
   * engine, writes nothing and checks no permission (the caller is the gate). Consumer:
   * `product_visibility_rules`.
   *
   * **Owner off:** this module is non-deactivatable, so the gate never refuses in practice;
   * were it off, resolving would throw `ModuleDisabledError` and a caller fails closed.
   */
  ctx.di.providePort<CatalogueReferencePricePort>(
    'catalogueReferencePricePort',
    ctx
      .asFunction(
        ({ priceLists, emFactory }: PriceListsCradle): CatalogueReferencePricePort =>
          new CatalogueReferencePriceService({
            emFactory,
            books: () => priceLists.handle.pricingEngine.bookPricing,
            productsByIds: (ids) => lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort').findPricingRefsByIds(ids),
            bookChannels: async (bookId) =>
              (
                await lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort').listChannelsForEntity(
                  'price-list',
                  bookId,
                )
              ).map((c) => c.id),
          }),
      )
      .singleton(),
  );

  ctx.di.providePort<PriceListReadPort>(
    'priceListReadPort',
    ctx.asFunction(({ emFactory }: PriceListsCradle) => new PriceListReadService(emFactory)).singleton(),
  );

  // Feature 160, FR-049 (owner ruling 2026-10-22) — the PIM price import's
  // seam, replacing `priceListAdminPort`. Both writes are the admin base-price
  // command (`contracts/price-book-write-port.md`); `providePort` makes it fail
  // closed while this module is absent.
  ctx.di.providePort<PriceBookWritePort>(
    'priceBookWritePort',
    ctx
      .asFunction(({ priceLists }: PriceListsCradle) =>
        createPriceBookWritePort({
          priceBookService: priceLists.handle.priceBookService,
          reads: priceLists.handle.priceBookReads,
        }),
      )
      .singleton(),
  );

  // Issue #1028 — the seam through which a module (an ERP or PIM connector)
  // writes one product's rows in one non-base book: a customer-group,
  // organization, catalogue or sale price. Its writes are the admin row batch's
  // planning and command (`PUT …/price-books/:id/rows`), audited as
  // `price_list.book_rows_set` / `price_list.book_rows_remove`; base books are
  // refused (they are `priceBookWritePort`'s). `providePort` makes it fail
  // closed while this module is absent.
  ctx.di.providePort<PriceBookRowWritePort>(
    'priceBookRowWritePort',
    ctx
      .asFunction(({ priceLists }: PriceListsCradle) =>
        createPriceBookRowWritePort({ priceBookService: priceLists.handle.priceBookService }),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    await ctx.cradle<PriceListsCradle>().priceLists.plugin(app);
  });

  /**
   * Feature 160 — the price-surface worker (`price_lists.surface`), attached with
   * `ctx.worker` so it stops with the module, and built only where the host says
   * this process consumes queues. The shared test server says neither: there a
   * the harness runs the worker's pass itself (`backend/test/helpers/price-surface.ts`).
   */
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<PriceListsCradle>();
    app.addHook('onClose', () => cradle.priceListsSurfaceProducer.close());
    startPriceSurfaceWorker({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      rebuildStale: () => cradle.priceLists.handle.pricingEngine.priceSurface.rebuildStale(),
      hasPendingWork: () => cradle.priceLists.handle.pricingEngine.priceSurface.hasPendingWork(),
      enqueue: () => cradle.priceListsSurfaceProducer.enqueue(),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
    });
  });

  /**
   * Issue #409 — the table-maintenance worker (`price_lists.table-maintenance`):
   * `VACUUM (ANALYZE)` of the row tables after a bulk write, on a connection
   * outside any transaction. Same gating as the surface worker above.
   */
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<PriceListsCradle>();
    app.addHook('onClose', () => cradle.priceListsTableMaintenance.close());
    startTableMaintenanceWorker({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      connection: () => cradle.emFactory().getConnection(),
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
    });
  });

  /**
   * Feature 160 (research R9) — catalogue facts and channel currencies decide
   * prices (category assignments, attribute values and flags, variants, a
   * channel's currencies), so their events bump the pricing generation, which
   * clears every process's cached prices, and mark on the price surface what
   * they concern (`contracts/price-surface.md` §4, owner ruling 2026-10-23): a
   * product event that product, a category event the products of its subtree,
   * an attribute event the products the rows on that attribute select, a
   * channel event every profile of the channel. `ctx.subscribe`, so nothing
   * runs while the module is off. A product's category assignment change is a
   * `product.updated.v1` (`changedFields: ['categoryIds']`), so no new
   * catalogue event is needed (T080 verified). A payload that does not name
   * what it concerns marks every profile — the safe direction.
   */
  const text = (value: unknown): string | null => (typeof value === 'string' && value.length > 0 ? value : null);
  type Payload = Record<string, unknown>;
  const product = (p: Payload): SurfaceChange => {
    const id = text(p['productId']);
    return id ? { kind: 'products', productIds: [id] } : { kind: 'all' };
  };
  const channel = (p: Payload): SurfaceChange => {
    const code = text(p['channelCode']);
    // `invalidateAll` is a change of more than one channel (a delete rebinding
    // orphans, the default flag moving): every profile.
    return code && p['invalidateAll'] !== true ? { kind: 'channels', channelCodes: [code] } : { kind: 'all' };
  };
  const surfaceSubscriptions = [
    ['product.created.v1', product],
    ['product.updated.v1', product],
    ['product.archived.v1', product],
    ['product.deleted.v1', product],
    [
      'attribute.updated.v1',
      (p: Payload): SurfaceChange => {
        const key = text(p['attributeKey']);
        return key ? { kind: 'attributes', attributeKeys: [key] } : { kind: 'all' };
      },
    ],
    ['sales_channels.identity_changed', channel],
    ['sales_channels.lifecycle_changed', channel],
  ] as const;
  for (const [event, changeOf] of surfaceSubscriptions) {
    ctx.subscribe(event, async (payload) => {
      const change = changeOf((payload ?? {}) as unknown as Payload);
      await ctx.cradle<PriceListsCradle>().priceLists.handle.pricingGeneration.bump(change);
    });
  }

  /**
   * Issue #3312 — `category.updated.v1` too, collected: a categories import announces one per
   * category it changed, and each bump recomputes the prices of the category's products. The bus
   * dispatches the signal after the commit's own events, so it bumps once for all of them. One
   * signal per event, so that one lost to a switch-off leaves no change waiting.
   */
  const updatedCategories = new Set<string | null>();
  ctx.subscribe('category.updated.v1', (payload) => {
    updatedCategories.add(text((payload as unknown as Payload)['categoryId']));
    ctx
      .cradle<PriceListsCradle>()
      .eventBus.emit(CATEGORY_UPDATES_COLLECTED_EVENT, { eventId: randomUUID(), occurredAt: new Date().toISOString() });
  });
  ctx.subscribe(CATEGORY_UPDATES_COLLECTED_EVENT, async () => {
    if (updatedCategories.size === 0) return;
    const ids = [...updatedCategories];
    updatedCategories.clear();
    const categoryIds = ids.filter((id) => id !== null);
    // A payload that names no category marks every profile, as above.
    const change: SurfaceChange = categoryIds.length < ids.length ? { kind: 'all' } : { kind: 'categories', categoryIds };
    await ctx.cradle<PriceListsCradle>().priceLists.handle.pricingGeneration.bump(change);
  });

  /**
   * Feature 161 (G15) — a catalogue variant delete cascades its price rows
   * away and can leave a book's product line holding none; the catalogue says
   * so with `product.updated.v1` (`changedFields: ['variants']`), and the line
   * is dropped here. `price_list_product_lines` is this module's own table.
   */
  ctx.subscribe('product.updated.v1', async (payload) => {
    const event = payload as { productId?: unknown; changedFields?: unknown };
    if (typeof event.productId !== 'string') return;
    if (Array.isArray(event.changedFields) && !event.changedFields.includes('variants')) return;
    await ctx.cradle<PriceListsCradle>().priceLists.handle.priceBookService.reconcileProductLines(event.productId);
  });

  /**
   * Feature 160 (D-287 P1, research R3) — a price book's channel set is the
   * `sales_channel_price_lists` bridge, which this module's migration creates,
   * so this module says where it is. Read and written only through
   * `SalesChannelMembershipService` (Principle XII); the kernel's channel-delete
   * path clears it like every other bridge.
   *
   * A **contribution** hook and deliberately unprobed (D-62/D-68), as for
   * `catalog`'s bridges: a registration is an inert statement about the schema,
   * and the rows outlive the module's operator switch.
   */
  ctx.onBoot(() => {
    const { salesChannelBridgeRegistry } = ctx.cradle<PriceListsCradle>();
    for (const bridge of salesChannelBridges) salesChannelBridgeRegistry.register(bridge);
  });

  /**
   * D-287 P0 — every process clears its pricing LRU when any process bumps the
   * pricing generation (a price write after commit, a status sweep that flipped
   * a list). The subscriber is the composition's one shared connection, as for
   * `custom_fields`' definition cache: ioredis puts a connection in subscriber
   * mode, so a per-module one would cost a socket per module. `start` is
   * idempotent and only adds a listener for this module's channel.
   *
   * Armed whatever the activation state: the module is `nonDeactivatable`, and
   * a stale cache in a process that missed a bump is worse than a listener
   * that clears an empty one.
   */
  ctx.onBoot(async () => {
    const { priceLists, redisSubscriber } = ctx.cradle<PriceListsCradle>();
    await priceLists.handle.pricingGeneration.start(redisSubscriber);
  });

  /**
   * Review 2, finding 4 (release 0.108.0) — the engine memoises the viewer's
   * tail of the display-mode chain under the pricing generation, and the tail
   * reads the two `pricing.*` display-mode settings. The settings admin API is
   * `settings`' write, so it reaches this module as `settings.value_changed`:
   * either key bumps the generation. A display mode is not on the price surface,
   * so nothing there is marked (`{ kind: 'none' }`).
   */
  const displayModeSettings: ReadonlySet<string> = new Set(Object.values(PRICING_SETTING_CODES));
  ctx.subscribe('settings.value_changed', async (payload) => {
    const code = (payload as { settingCode?: unknown } | null)?.settingCode;
    if (typeof code !== 'string' || !displayModeSettings.has(code)) return;
    await ctx.cradle<PriceListsCradle>().priceLists.handle.pricingGeneration.bump({ kind: 'none' });
  });

  /**
   * This module's rows carry a currency code, so it answers "who still points at
   * this currency?" about its own tables (feature 077, D-87), where the owner used
   * to count them with SQL naming this module's tables.
   *
   * A **contribution** hook: it pushes an inert descriptor into `currencyReferenceRegistry`,
   * an ungated registry, and carries no presence probe (D-62/D-68). Probing
   * would be wrong in the dangerous direction — a switched-off module still owns
   * the rows, so its currency must still refuse the delete, which is the
   * enumeration policy the registry states.
   */
  ctx.onBoot(() => {
    registerPriceListCurrencyReferences(
      lazyPort<DictionaryReferenceRegistryPort>(ctx, 'currencyReferenceRegistry'),
      ctx.cradle<PriceListsCradle>().emFactory,
    );
  });

  /**
   * What an audit row about a price list is called, and where the admin app shows it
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
    registerPriceListAuditReferences(
      lazyPort<AuditReferenceRegistryPort>(ctx, 'auditReferenceRegistry'),
      ctx.cradle<PriceListsCradle>().emFactory,
    );
  });
  /**
   * `specs/192-organization-merge/` T048 — this module's part of an
   * Organization merge, in the `configuration` phase: the loser's price-book
   * audience memberships are unioned into the survivor's and its display-mode
   * override fills the survivor's gap, through `price_list.merge_reassign`; the
   * pricing generation is bumped after each batch. Registration only; the
   * platform's runner calls it.
   */
  ctx.merge.participate(
    'organization',
    PRICE_LISTS_MERGE_PARTICIPATION_KEY,
    new PriceListOrganizationMergeParticipant({
      emFactory: () => ctx.cradle<PriceListsCradle>().emFactory(),
      commandBus: () => ctx.cradle<PriceListsCradle>().commandBus,
      bumpPricing: (change, bumpOptions) =>
        ctx.cradle<PriceListsCradle>().priceLists.handle.pricingGeneration.bump(change, bumpOptions),
    }),
  );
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
  PriceDisplayModeOverride,
  PriceListMatrixEntry,
  PriceList,
  // Feature 160 (D-287 P1) — price books.
  PriceListAudienceMember,
  PriceListPrecedence,
  PriceProfile,
  PriceProfilePrice,
  // Feature 161 (G15) — a book's product lines.
  PriceListProductLine,
  // Feature 160 (owner ruling 2026-10-23) — the surface's (profile, product) marks.
  PriceProfileStaleProduct,
  // Issue #470 (owner ruling O-3) — the book's price-change history.
  PriceListValueChange,
  PriceListRowValueChange,
];

/**
 * The sales-channel bridges this module owns (feature 160): a price book's
 * channel set. Published by name, as every bridge owner publishes its own, so a
 * harness that composes no platform declares it from here rather than holding a
 * copy of the table name (`backend/test/helpers/channel-bridges.ts`).
 *
 * The default convention: a book bound to no channel is offered in **no**
 * channel (data-model §2). The base books are channel-independent by D-287 and
 * are never bound, which the resolver knows; nothing reads them through this.
 */
export const salesChannelBridges: ReadonlyArray<{
  readonly entityType: ChannelMemberEntityType;
  readonly table: string;
  readonly entityIdColumn: string;
}> = [{ entityType: 'price-list', table: 'sales_channel_price_lists', entityIdColumn: 'price_list_id' }];

/**
 * Feature 160 (FR-044) — the demo's prices, published **by name** on
 * `./backend` for `@endora-commerce/demo-composition`'s price-book step: base
 * prices for every demo product and the E1–E3 books. A composition step
 * because every row names another module's (feature 113 §5.1); the functions
 * write only this module's tables, over the `EntityManager` the demo runner
 * hands the composition, and use the entity classes this package's `entities`
 * array registered: a host program is composed against this package's `dist`
 * while the ORM is registered from that array, so a filesystem path into this
 * source would evaluate the entities a second time and `em.create` a class the
 * ORM has never heard of (D-160.6.1). D-168 bars an entity class from leaving
 * by this door; a function is not an entity.
 */
export { seedDemoPriceBooks, withdrawDemoPriceBooks, type DemoPriceBookRefs } from './demo/seed.js';
export { DEMO_PRICE_BOOKS, DEMO_VECTOR_SKUS, demoBasePrice } from './demo/rows.js';

/**
 * The display-mode service, published **by name** for the same reason as the
 * demo functions above: host-side tests construct it directly over their own
 * `EntityManager`, in a process that already holds this package's published
 * artefact, and a second copy would `em.create` an entity the ORM never
 * registered (D-160.6.1). The container name `priceListService` stays the
 * production seam.
 */
export { PriceListService } from './services/price-list-service.js';
