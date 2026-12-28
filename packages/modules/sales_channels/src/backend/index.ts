import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type {
  AssetReadPort,
  DictionaryValidator,
  SalesChannelAttributionRegistryPort,
  SettingWriteValidatorRegistryPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { lazyPort } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type {
  SalesChannelsCache,
  SalesChannelsCacheInvalidation,
} from '@endora-commerce/platform/kernel';
import type {
  SalesChannelAccessCacheInvalidation,
  SalesChannelAccessPort,
  SalesChannelMembershipPort,
  SalesChannelResolutionPort,
  SettingsReadPort,
} from '@endora-commerce/platform/kernel';
import { SalesChannelAttributionRegistry } from './services/sales-channel-attribution-registry.js';
import { SalesChannelsService } from './services/sales-channels.service.js';
import type { AdminAuditContext, ChannelBridgeRead } from './services/sales-channels.service.js';
import { createSalesChannelTimeZoneValidator } from './services/time-zone-validator.js';
import { registerSalesChannelsAdminRoutes } from './routes.admin.js';
import { registerSalesChannelsStorefrontRoutes } from './routes.storefront.js';

/**
 * `sales_channels` — what is left after the kernel took the resolution
 * machinery (feature 072, wave 2, T110).
 *
 * T019 moved the cache, the resolver, the membership service, the middleware
 * and the default-channel reconciler into `kernel/sales-channels/`, and this
 * conversion finishes the thought: a composition root composes those through
 * `composeSalesChannelsKernel`, and the module keeps only what an operator
 * would recognise as the module — the admin CRUD service and its routes.
 *
 * The division is not cosmetic. Resolving which channel a request belongs to
 * backs every channel-scoped read in the platform (Principle XII), so it must
 * not be gated on this module: switching the administration screens off would
 * otherwise leave every storefront request with no resolved channel.
 *
 * **`dictionaryValidator` was optional, and never once supplied.** Neither
 * composition passed it, so `SalesChannelsService` has been skipping the
 * language- and currency-code checks it declares — creating a channel with a
 * language nothing in the platform speaks is accepted today, silently. It is a
 * declared dependency now, not an option: its absence removes a check rather
 * than a capability, which is the line these conversions have been drawing.
 */

export interface SalesChannelsCradle {
  readonly emFactory: () => EntityManager;
  readonly eventBus: EventBus;
  /** Every channel write is a Command (Principle XIII): D-51, #467, #2474. */
  readonly commandBus: CommandBus;
  readonly requireAdmin: RequireAdminFactory;
  readonly adminAuditActorResolver: (req: FastifyRequest) => AdminAuditContext;
  /** Kernel-composed, so it is the same cache the resolver reads through. */
  readonly salesChannelsCache: SalesChannelsCache;
  readonly salesChannelMembershipPort: SalesChannelMembershipPort;
  readonly dictionaryValidator: DictionaryValidator;
  /**
   * Owned here, contributed to from `orders` and `quote_requests` (feature 075,
   * D-87). A plain registration, not a port: a contributor pushes into it from
   * a boot hook, and a gate there would stop the backend from starting.
   */
  readonly salesChannelAttributionRegistry: SalesChannelAttributionRegistryPort;
  readonly salesChannelsService: SalesChannelsService;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({
    /**
     * "Who is still attributed to this channel?" — the contribution seam the
     * FR-006 delete guard reads (feature 075, D-87). `SalesChannelsService`
     * used to answer it here, with one statement naming `orders` and
     * `quote_requests`; each owner counts its own rows now.
     *
     * `di.register`, not `di.providePort`: `orders` and `quote_requests` push
     * into this from their own boot hooks, and a gate resolved there would
     * refuse at a point in the boot that has nothing to answer. This module is
     * `nonDeactivatable`, so there is no flip for a gate to protect either.
     */
    salesChannelAttributionRegistry: ctx
      .asFunction(
        (): SalesChannelAttributionRegistryPort => new SalesChannelAttributionRegistry(),
      )
      .singleton(),
  });

  ctx.di.providePort(
    'salesChannelsService',
    ctx
      .asFunction(
        ({
          emFactory,
          eventBus,
          commandBus,
          salesChannelAttributionRegistry,
        }: SalesChannelsCradle) =>
          new SalesChannelsService(
            emFactory,
            eventBus,
            // Another module's port, so it is resolved per call rather than
            // captured. Required since feature 075 — the branch its absence
            // used to take was a raw `select` over `languages` and
            // `currencies`, and it is gone.
            lazyPort<DictionaryValidator>(ctx, 'dictionaryValidator'),
            // This module's own registration, so it is captured like `emFactory`.
            salesChannelAttributionRegistry,
            // Feature 120 (FR-015) — which table holds each entity type's
            // memberships, said by the module that owns the entity type. A
            // kernel registration a root contributes, resolved per call rather
            // than captured for the same reason `salesChannelsCache` is: the
            // registry is filled by every owning module's boot hook, so a value
            // captured while this module registers would be the empty one.
            lazyPort<ChannelBridgeRead>(ctx, 'salesChannelBridgeRegistry'),
            // A deployment input, like `emFactory` and `eventBus` — not a port,
            // so it is captured with them. Required: every write the service
            // makes is a Command, and it writes no audit row by hand (#2474).
            commandBus,
            // Resolved per call rather than captured: the cache is composed by a
            // root. Narrowed to the invalidating half (D-93): this service drops
            // the cache at its write seam and must not be able to seed it, which
            // is the resolver's job.
            lazyPort<SalesChannelsCacheInvalidation>(ctx, 'salesChannelsCache'),
            // Feature 154 — kernel-composed, resolved per call like the channel
            // cache, and narrowed to the invalidating half for the same reason.
            lazyPort<SalesChannelAccessCacheInvalidation>(ctx, 'salesChannelAccessCache'),
            // Issue #544 — a newly set logo must be a file the administrator
            // may see in the library. Another module's port, resolved per call.
            lazyPort<AssetReadPort>(ctx, 'assetReadPort'),
            // The kernel's membership port, asked whether the system default is
            // governed before a delete rebinds product orphans there. Resolved per call.
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
          ),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    const { salesChannelMembershipPort, requireAdmin } = ctx.cradle<SalesChannelsCradle>();

    await registerSalesChannelsAdminRoutes(app, {
      // Lazily, even though the module owns this port: route *registration* runs
      // inside `buildServer` whatever the module's effective state is, so
      // destructuring the gate here would stop the next start instead of
      // stopping the routes (D-40).
      salesChannelsService: lazyPort<SalesChannelsService>(ctx, 'salesChannelsService'),
      membershipService: salesChannelMembershipPort,
      requireAdmin,
      resolveAdminAuditContext: (req) =>
        ctx.cradle<SalesChannelsCradle>().adminAuditActorResolver(req),
    });

    // The public reads of the resolved channel: its identity, and whether this
    // viewer may use it (feature 154). Registered beside the admin surface
    // rather than in a second `ctx.routes` call.
    await registerSalesChannelsStorefrontRoutes(app, {
      // Kernel-provided (feature 154), resolved per call like every port here.
      accessPort: lazyPort<SalesChannelAccessPort>(ctx, 'salesChannelAccessPort'),
      resolution: lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
      settings: lazyPort<SettingsReadPort>(ctx, 'settingsReadPort'),
    });
  });

  // Issue #2991 — a contribution into `settings`' validator registry, so it carries no probe.
  ctx.onBoot(() => {
    lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry').register(
      createSalesChannelTimeZoneValidator(),
    );
  });
}

/**
 * This module owns **no persisted entity**, and says so with an empty array
 * rather than by omission (D-168).
 *
 * The two are not the same thing to the platform. When the package is
 * *installed*, `src/packages/package-runtime.ts` reads `exported['entities']`
 * and answers a missing export with `[]` — so "this module has no table" and
 * "somebody forgot the array" arrive at the host as the same silence, and the
 * only symptom of the second is a query against a table nobody created. The
 * declaration is what makes the first case a statement.
 *
 * A first entity added here goes in this array in the same merge request, and
 * `test/unit/packages/module-package-entity-surface.test.ts` is what says so.
 */
export const entities: readonly never[] = [];
