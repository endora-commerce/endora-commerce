import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { EntityManager } from '@mikro-orm/postgresql';
import type {
  AdminUserReadPort,
  CatalogProductAvailabilityPort,
  CustomerAccountReadPort,
  DisplayMode,
  SalesRepAssignmentPort,
  SettingsAdminPort,
} from '@endora-commerce/contracts';
import { SalesChannel, type PlatformLogger } from '@endora-commerce/platform/kernel';
import { PriceListService } from './services/price-list-service.js';
import { PricingService } from './services/pricing-service.js';
import type { CachedBookLine, ChannelBridgeSubquery, ViewerModeKey } from './services/book-pricing.js';
import type { ProfilePricingCacheKey } from './services/pricing-cache.js';
import type { PricingProfile, ProfileMemoKey } from './services/pricing-profile.js';
import { PriceBookService } from './services/price-book-service.js';
import { PriceBookReads } from './services/price-book-reads.js';
import { PriceBookHistory } from './services/price-book-history.js';
import { readShowListPrice, registerPriceBookRoutes } from './routes.price-books.js';
import { registerPriceBookListViewRoutes } from './routes.list-views.js';
import { PriceBookListViewService } from './services/price-book-list-view-service.js';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { PriceListTargetReads } from './services/price-list-service.js';
import type { PricingServiceContract } from './services/pricing-service.interface.js';
import { PriceListStatusWorker, type SweepResult } from './services/price-list-status-worker.js';
import { PricingCache } from './services/pricing-cache.js';
import {
  PricingGeneration,
  type PricingGenerationPublisher,
} from './services/pricing-generation.js';
import type { SurfaceChange } from './services/surface-change.js';
import { BuyerLinePriceService } from './services/buyer-line-price-service.js';
import { registerPricingRoutes } from './routes.js';
import { registerStorefrontPricingRoutes } from './routes.storefront.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { RequireAdminFactory, SettingsReadPort } from '@endora-commerce/platform/kernel';
import { requestProductScope, type PriceBookProductVisibility } from './services/admin-product-visibility.js';
import type { AdminProductVisibilityScope } from '@endora-commerce/contracts';
import {
  effectiveState,
  enterSystemScope,
  rethrowIfModuleDisabled,
} from '@endora-commerce/platform/kernel';

const STATUS_SWEEP_INTERVAL_MS = 5 * 60 * 1000;

export const STATUS_SWEEP_SCOPE_REASON = 'price_lists: status sweep';

/**
 * The body of one tick of the status sweeper's timer: ask whether any price
 * list is due to change status, and open the system scope only when one is
 * (issue #120). Answers what the sweep flipped, or `null` when it did not run.
 *
 * Entering the scope is what writes the `tenant.escape_hatch` audit record, and
 * a tick is five minutes from the last — further apart than the audit writer's
 * aggregation window — so a scope entered on every tick is 288 audit rows a day
 * on an installation whose price lists carry no dates at all.
 *
 * **The question is asked outside any scope and answers yes or no, nothing
 * else** (`PriceListStatusWorker.hasDueTransitions`). Everything the sweep
 * reads or writes is still read inside the scope, by `sweep()` itself — the
 * answer decides only *whether* the scope is entered.
 *
 * **A question that cannot be answered counts as yes.** The tick then runs as
 * it always did, scope and audit record included: a failing probe may cost an
 * audit row, and can never save one.
 *
 * The scope opens here, for the timer, and not inside `sweep()`: the same
 * method is reachable from an admin route (`routes.ts`), where it already runs
 * inside the request's scope and must not open a second one (feature 072,
 * T034).
 */
export async function statusSweepTick(
  worker: Pick<PriceListStatusWorker, 'sweep' | 'hasDueTransitions'>,
): Promise<SweepResult | null> {
  let hasWork = true;
  try {
    hasWork = await worker.hasDueTransitions();
  } catch (error) {
    rethrowIfModuleDisabled(error);
    hasWork = true;
  }
  if (!hasWork) return null;
  return enterSystemScope(STATUS_SWEEP_SCOPE_REASON, () => worker.sweep(), {
    entryPoint: 'interval',
  });
}

export interface PriceListsAuditContext {
  actorAdminUserId: string;
  impersonatedCustomerAccountId?: string | null;
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

export interface PriceListsModuleOptions {
  emFactory: () => EntityManager;
  requireAdmin: RequireAdminFactory;
  /** Issue #408 — records a change to another administrator's saved view of the price-book list. */
  log?: Pick<PlatformLogger, 'info'>;
  /**
   * Set to `false` to skip the in-process status sweeper (tests drive
   * the worker directly via `internal/sweep`; production keeps it on).
   * The platform doesn't yet ship a BullMQ-class repeatable-job
   * registry — when it does, swap this for a Queue/Worker pair on the
   * existing pricing queue (research §R13).
   */
  enableStatusSweeper?: boolean;
  /** Pass `0` to disable the in-memory pricing LRU (tests). */
  pricingCacheTtlMs?: number;
  /**
   * D-287 P0 — where a pricing generation bump is announced to every other
   * process. Absent, a bump clears this process only (the behaviour before it
   * existed). The subscribing half is armed by the module's boot hook.
   */
  pricingGenerationPublisher?: PricingGenerationPublisher;
  /** Feature 054 — audits `patch` co-transactionally when provided. */
  commandBus?: CommandBus;
  /**
   * Spec 202 (T044) — `product_visibility_rules`' admin scope for the price book grid, presence-
   * decided by the wiring, and the acting administrator's id. Both or neither: without them the
   * grid reads with the system scope (fixtures).
   */
  productVisibility?: PriceBookProductVisibility;
  resolveAdminUserId?: (req: FastifyRequest) => string;
  /** Feature 024 — resolves the admin actor identity for audit entries. */
  resolveAdminAuditContext?: (req: FastifyRequest) => {
    actorAdminUserId: string;
    impersonatedCustomerAccountId?: string | null;
  };
  /**
   * Feature 056 — resolves the acting org's inheritance chain (nearest-first)
   * so a descendant inherits an ancestor's org-named price list. Absent ⇒ flat.
   */
  resolveOrgChain?: (orgId: string) => Promise<readonly string[]>;
  /**
   * Feature 075 Phase C — the neighbour read ports this module resolves instead
   * of importing `catalog`'s, `organizations`' and `customer_accounts`'
   * entities. Required: every one of them is a real dependency this module has
   * always had, and the manifest declares all of them.
   */
  targetReads: PriceListTargetReads;
  /**
   * Feature 163 — `catalogProductAvailabilityPort`, owned by `catalog` (a
   * declared dependency). The two storefront probes answer only about a product
   * available at the request's (channel, language) to the caller.
   */
  catalogAvailability: CatalogProductAvailabilityPort;
  /**
   * Feature 076 (D-79) — the admin resolved-price probe's customer read. It is
   * not a rule target, so it is its own option rather than a fifth member of
   * `targetReads`.
   */
  customerAccountRead: CustomerAccountReadPort;
  /**
   * Issue #470 stage 3 — `admin_users`' read port (a declared dependency): the
   * price-change history names an administrator actor. One lookup per page.
   */
  adminUserRead: AdminUserReadPort;
  /**
   * Feature 146 (threat model T8) — `organizations`' sales-rep scope. The admin
   * resolved-price probe answers a non-platform admin only about organizations
   * they may see.
   */
  salesRepScope: SalesRepAssignmentPort;
  /**
   * Feature 160 — the kernel's membership accessor: a price book's channel set
   * is the registered `price-list` bridge, read through its sanctioned
   * subquery and written through `replaceChannelsForEntity` (Principle XII).
   */
  salesChannelMembership?: Pick<
    SalesChannelMembershipPort,
    'entityIdsInChannelSubquery' | 'replaceChannelsForEntity' | 'listChannelsForEntity'
  >;
  /**
   * Feature 160 (G8, G9) — `pricing.show_list_price`: read through the settings
   * module's cached getter, written by the settings admin port inside one
   * audited command.
   */
  settingsRead?: SettingsReadPort;
  settingsAdmin?: SettingsAdminPort;
  /** Feature 160 — ask the `price_lists.surface` worker for a rebuild (best effort). */
  requestSurfaceRebuild?: () => Promise<void>;
  /** Issue #409 — ask for `VACUUM (ANALYZE)` of the row tables after a bulk row write (best effort). */
  requestTableMaintenance?: () => Promise<unknown>;
  /**
   * Spec 202 (R-6) — what the writer does once per bump, after commit and after the price
   * surface's marking: announce `price_lists.catalogue_prices_changed` and move the change
   * watermark. Best effort, like the bump.
   */
  announceCataloguePricesChanged?: (change: SurfaceChange) => Promise<void>;
}

export interface PriceListsModuleHandle {
  priceListService: PriceListService;
  pricingService: PricingServiceContract;
  statusWorker: PriceListStatusWorker;
  /**
   * Feature 146 — the probe's body as a service, behind both the admin probe and
   * `buyerLinePricePort`, so the two cannot drift (research R2).
   */
  buyerLinePriceService: BuyerLinePriceService;
  /**
   * D-287 P0 — this process's pricing generation: the boot hook arms its
   * subscriber, and every writer bumps it after commit.
   */
  pricingGeneration: PricingGeneration;
  /** Feature 160 — the price-book write service (base prices, books, rows, channel sets). */
  priceBookService: PriceBookService;
  /** Feature 160 — the price-book reads (the admin list, G1), for `priceBookWritePort`. */
  priceBookReads: PriceBookReads;
  /** Feature 160 — the engine itself, for the surface worker and the subscriptions. */
  pricingEngine: PricingService;
}

export function priceListsModule(options: PriceListsModuleOptions): {
  plugin: (app: FastifyInstance) => Promise<void>;
  handle: PriceListsModuleHandle;
} {
  const ttl = options.pricingCacheTtlMs !== undefined ? { ttlMs: options.pricingCacheTtlMs } : {};
  // Feature 160 — the price-book engine's layers: answers keyed by pricing
  // profile, and the profile memo per organization chain, group, channel and
  // currency (research R6). Same TTL, same generation.
  const bookCache = new PricingCache<CachedBookLine, ProfilePricingCacheKey>(ttl);
  const profileMemo = new PricingCache<PricingProfile, ProfileMemoKey>(ttl);
  // Review 2, finding 4 — the display-mode chain's viewer tail, per generation.
  const viewerModeMemo = new PricingCache<DisplayMode, ViewerModeKey>(ttl);
  let pricingEngine: PricingService | undefined;
  // Every writer tells the generation, never the LRU directly: a bump clears
  // this process's layers and announces itself to every other process.
  const pricingGeneration = new PricingGeneration(
    {
      invalidateAll: () => {
        bookCache.invalidateAll();
        profileMemo.invalidateAll();
        // The one clear of the viewer-mode memo; its key's generation is the
        // guard for a write committing mid-read (review 3, B2).
        viewerModeMemo.invalidateAll();
        pricingEngine?.bookPricing.invalidateAll();
      },
    },
    options.pricingGenerationPublisher,
    // Feature 160 — the writer marks what its change moved on the price
    // surface after its commit (`contracts/price-surface.md` §4).
    async (change, bumpOptions) => {
      try {
        if (bumpOptions.marked) await pricingEngine?.priceSurface.requestRefresh();
        else await pricingEngine?.priceSurface.markChanged(change);
      } finally {
        // Spec 202 (R-6) — and announces it, names only, whatever the marking did — unless
        // the writer said the bump publishes nothing (an Organization merge step, spec 192 R-13).
        if (bumpOptions.announceCataloguePrices) await options.announceCataloguePricesChanged?.(change);
      }
    },
  );
  const priceListService = new PriceListService(options.emFactory, pricingGeneration, options.targetReads);
  // This module builds the engine; a deployment that overrides it wraps the
  // `pricingService` **registration** from an overlay module's
  // `ctx.di.decorate` (D-103), so nothing about the override reaches this
  // factory. It used to: `decoratePricingService` was a contribution point a
  // composition root filled from a file under `apps/<deployment>/decorations/`,
  // and that seam is retired — one mechanism, and it is the one that needs no
  // edit here when a second deployment overrides a second service.
  //
  // Consumers read `handle.pricingService` as the *contract* rather than as the
  // class, and that still matters: what the container hands out is a wrapper
  // whenever a deployment decorates the registration.
  pricingEngine = new PricingService(
    options.emFactory,
    options.resolveOrgChain,
    options.targetReads,
    // D-287 P0 — the customer's own group, for callers that name the account.
    options.customerAccountRead,
    {
      ...(options.salesChannelMembership
        ? { channelBridge: options.salesChannelMembership as ChannelBridgeSubquery }
        : {}),
      bookCache,
      profileMemo,
      viewerModeMemo,
      ...(options.requestSurfaceRebuild ? { requestSurfaceRebuild: options.requestSurfaceRebuild } : {}),
      ...(options.salesChannelMembership
        ? {
            bookChannels: async (bookId: string) =>
              (await options.salesChannelMembership!.listChannelsForEntity('price-list', bookId)).map((c) => c.id),
          }
        : {}),
      showListPrice: () => readShowListPrice(options.settingsRead),
    },
  );
  const pricingService: PricingServiceContract = pricingEngine;
  const priceBookReads = new PriceBookReads({
    emFactory: options.emFactory,
    ...(options.salesChannelMembership ? { channelBridge: options.salesChannelMembership } : {}),
    catalogProductRead: options.targetReads.catalogProductRead,
    catalogCategoryRead: options.targetReads.catalogCategoryRead,
    catalogAttributeRead: options.targetReads.catalogAttributeRead,
    ...(options.productVisibility ? { productVisibility: options.productVisibility } : {}),
  });
  // Issue #3366 — the engine has a price surface only over the channel sets of the books.
  const markWithin = options.salesChannelMembership
    ? (em: EntityManager, change: SurfaceChange) => pricingEngine!.priceSurface.markWithin(em, change)
    : undefined;
  const priceBookService = new PriceBookService({
    emFactory: options.emFactory,
    ...(markWithin ? { markWithin } : {}),
    ...(options.commandBus ? { commandBus: options.commandBus } : {}),
    pricingGeneration,
    ...(options.salesChannelMembership ? { channelMembership: options.salesChannelMembership } : {}),
    targetReads: options.targetReads,
    reads: priceBookReads,
    ...(options.requestTableMaintenance ? { requestTableMaintenance: options.requestTableMaintenance } : {}),
    ...(options.productVisibility ? { productVisibility: options.productVisibility } : {}),
  });
  const priceBookHistory = new PriceBookHistory({
    emFactory: options.emFactory,
    reads: priceBookReads,
    adminUsers: options.adminUserRead,
  });
  const statusWorker = new PriceListStatusWorker(options.emFactory, pricingGeneration, markWithin);
  // One engine instance behind the probe and the port alike: a quote's "price
  // at request" and its "current price" must be the same question.
  const buyerLinePriceService = new BuyerLinePriceService({
    pricingService,
    catalogProductRead: options.targetReads.catalogProductRead,
    customerAccountRead: options.customerAccountRead,
    organizationDetails: options.targetReads.organizationDetails,
    salesChannels: {
      findById: (id) => options.emFactory().findOne(SalesChannel, { id }),
      findSystemDefault: () => options.emFactory().findOne(SalesChannel, { systemDefault: true }),
    },
  });

  return {
    handle: {
      priceListService,
      pricingService,
      statusWorker,
      buyerLinePriceService,
      pricingGeneration,
      priceBookService,
      priceBookReads,
      pricingEngine,
    },
    plugin: async (app: FastifyInstance) => {
      await registerPricingRoutes(app, { priceListService, requireAdmin: options.requireAdmin });
      // Spec 202 — the caller's admin product visibility, per request (system without the wiring).
      const productScopeOf: (request: FastifyRequest) => Promise<AdminProductVisibilityScope> = requestProductScope(options);
      await registerPriceBookRoutes(app, {
        productScopeOf,
        productPredicateOf: async (request, column) =>
          options.productVisibility
            ? options.productVisibility.productPredicate(await productScopeOf(request), column)
            : { kind: 'none' },
        productHiddenFrom: async (scope, productId) =>
          options.productVisibility ? options.productVisibility.productHidden(scope, productId) : false,
        priceBookService,
        reads: priceBookReads,
        history: priceBookHistory,
        buyerLinePriceService,
        emFactory: options.emFactory,
        requireAdmin: options.requireAdmin,
        organizationDetails: options.targetReads.organizationDetails,
        customerGroupRead: options.targetReads.customerGroupRead,
        customerAccountRead: options.customerAccountRead,
        catalogCategoryRead: options.targetReads.catalogCategoryRead,
        catalogAttributeRead: options.targetReads.catalogAttributeRead,
        salesRepScope: options.salesRepScope,
        statusWorker,
        activePrecedence: async () => {
          const active = await pricingEngine!.bookPricing.precedence.active();
          return { version: active.version, config: active.config };
        },
        ...(options.settingsRead ? { settingsRead: options.settingsRead } : {}),
        ...(options.settingsAdmin ? { settingsAdmin: options.settingsAdmin } : {}),
        ...(options.commandBus ? { commandBus: options.commandBus } : {}),
        ...(options.resolveAdminAuditContext ? { resolveAdminAuditContext: options.resolveAdminAuditContext } : {}),
      });
      await registerPriceBookListViewRoutes(app, {
        listViewService: new PriceBookListViewService(options.emFactory, options.log),
        requireAdmin: options.requireAdmin,
      });
      await registerStorefrontPricingRoutes(app, {
        priceListService,
        pricingService,
        emFactory: options.emFactory,
        catalogProductRead: options.targetReads.catalogProductRead,
        organizationDetails: options.targetReads.organizationDetails,
        catalogAvailability: options.catalogAvailability,
      });

      if (options.enableStatusSweeper !== false) {
        const handle = setInterval(() => {
          // Presence is asked first, and outside the promise chain's `catch`
          // (issue #126). The route seam gates *requests*; this body is not one,
          // so it runs at boot whatever the effective state, and a timer
          // callback has nowhere to throw to — `ModuleDisabledError` cannot
          // propagate from here and must be *decided*, not caught. Asking it
          // below, inside the `catch`, would make a switched-off module and a
          // genuinely failed sweep the same silent no-op — and a sweep that runs
          // while price lists are off changes what customers are charged.
          if (!effectiveState.isPresent('price_lists')) return;
          // Feature 072 (T034) — the timer is the entry point, so the scope
          // opens for it and not inside `sweep()`. Issue #120 — and only on a
          // tick that has a transition to make: `statusSweepTick` asks first,
          // outside any scope, and answers `null` when nothing was due.
          statusSweepTick(statusWorker)
            .then((result) => {
              if (result && (result.scheduledToActive > 0 || result.activeToExpired > 0)) {
                app.log.info(
                  { result },
                  'price-list status sweep flipped lifecycle rows',
                );
              }
            })
            .catch((err: unknown) => {
              app.log.error({ err }, 'price-list status sweep failed');
            })
            // Whatever the sweep did: marks whose request was lost (the process ended after the
            // commit, the queue refused it) wait for nothing else.
            .then(() => (markWithin ? pricingEngine!.priceSurface.requestPending() : undefined))
            .catch((err: unknown) => {
              app.log.error({ err }, 'price surface: the check for waiting marks failed');
            });
        }, STATUS_SWEEP_INTERVAL_MS);
        // Don't keep the Node process alive purely for the sweeper.
        if (typeof handle.unref === 'function') handle.unref();
        app.addHook('onClose', async () => {
          clearInterval(handle);
        });
      }
    },
  };
}
