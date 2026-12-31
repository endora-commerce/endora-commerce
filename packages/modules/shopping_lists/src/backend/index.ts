import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import { CUSTOMER_ACCOUNT_CREATED_EVENT } from '@endora-commerce/contracts';
import type {
  CartShoppingListRegistryPort,
  CartWritePort,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  OrganizationPermissionPort,
  RfqCustomerPort,
} from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { lazyPort } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import { registerCustomerErasure } from './customer-erasure.js';
import { shoppingListsModule, type ShoppingListsModuleOptions } from './plugin.js';
import { ShoppingListService } from './services/shopping-list-service.js';
import { createCartShoppingLists } from './services/cart-shopping-lists.js';
import { ShoppingListItem } from './entities/shopping-list-item.entity.js';
import { ShoppingList } from './entities/shopping-list.entity.js';
import { ShoppingListOrganizationMergeParticipant } from './merge/organization-merge-participant.js';

/**
 * `shopping_lists` — six optional options that decided which routes exist
 * (feature 072, wave 3, T133).
 *
 * `requireAdmin`, `auditLog`, `getOrderService` and `resolveOneClickEnabled`
 * did not merely change behaviour when omitted: each gates a *route group*, so
 * absence silently produced a module with fewer endpoints. Both compositions
 * passed all four, so the reduced shape was never anyone's deployment — but it
 * was reachable by forgetting an argument, which is the thing these conversions
 * remove.
 *
 * T139 took most of that with it. Six of those options — and three more —
 * existed only to serve the `quick_order` surfaces this module mounted, and
 * they moved to that module when it became a lifecycle participant of its own.
 * What is left is a module with one route file and one service.
 *
 * One name stays a composition's, and it is a genuine cross-module reach this
 * module must not make directly: the RFQ service it converts a list into.
 *
 * The third is gone. `carts` owns the bridge its basket reaches the lists
 * through, and this module registers itself there at boot (issue #3111).
 *
 * The cart write surface is read as a port for the same reason — and deleting
 * the degraded copy this module used to build is the substantive half of that
 * change, not the tidy half.
 *
 * Feature 075 Phase C finished what those port names started. Both service
 * resolutions were *typed* by importing `carts`' and `quote_requests`'
 * classes, so the container name was decoupled and the type was not; they name
 * `CartWritePort` and `RfqCustomerPort` now. The third edge was the real one:
 * `ShoppingListService` queried `catalog`'s `products` table directly, which no
 * gate can reach, so a list kept accepting and converting items out of a
 * `catalog` an operator had switched off.
 */

/** What `shopping_lists` resolves from the container, and the names it owns. */
export interface ShoppingListsCradle {
  readonly emFactory: () => EntityManager;
  readonly auditLogService: AuditPort;
  readonly requireCustomer: ShoppingListsModuleOptions['requireCustomer'];
  readonly customerContextResolver: ShoppingListsModuleOptions['resolveCustomerContext'];
  readonly rfqService: RfqCustomerPort;
  /**
   * The composed cart write surface. Until T136 this module built its own,
   * degraded copy — no pricing, no approval re-arm, no audit row and no
   * recompute-cache invalidation on any line added through save-to-list.
   */
  readonly cartWritePort: CartWritePort;
  /** This module's one service; the subscription below reads it per event. */
  readonly shoppingListService: ShoppingListService;
  /**
   * Contribution point: hands this module's service to the composition. Nothing here needs it since issue
   * #3111; a composition that still contributes it is still called.
   *
   * @deprecated since 0.117.0; use `cartShoppingListRegistry` instead.
   */
  readonly shoppingListServiceSink: (service: ShoppingListService) => void;
  readonly shoppingLists: ReturnType<typeof shoppingListsModule>;
}

export function registerModule(ctx: ModuleContext): void {
  ctx.di.register({ shoppingListsCustomerErasure: ctx.asFunction(registerCustomerErasure(ctx)).singleton() });

  const permissions = lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort');
  ctx.di.register({
    shoppingListServiceSink: ctx
      .asFunction((): ShoppingListsCradle['shoppingListServiceSink'] => () => undefined)
      .singleton(),

    shoppingListService: ctx
      .asFunction(
        ({ emFactory }: ShoppingListsCradle) =>
          // Three published ports, never captured: the proxies resolve per
          // call, so a switched-off owner answers 503 `MODULE_DISABLED` at the
          // call rather than through a gate frozen at composition time.
          // `cartWritePort` replaces `cartService`, which handed out the class;
          // it carries the four operations a caller outside `carts` has any
          // business making.
          new ShoppingListService(
            emFactory,
            lazyPort<CartWritePort>(ctx, 'cartWritePort'),
            lazyPort<RfqCustomerPort>(ctx, 'rfqService'),
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            // Issue #259 — the channel assortment gate on the save seam. A
            // kernel registration, not a module's, so there is no edge to
            // declare here.
            lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
            // Feature 163 — `catalog`'s availability answer for the save seam
            // and the conversions; `catalog` is a binding dependency already.
            lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
          ),
      )
      .singleton(),

    shoppingLists: ctx
      .asFunction(({ emFactory, shoppingListService }: ShoppingListsCradle) =>
        shoppingListsModule({
          emFactory,
          shoppingListService,
          requireCustomer: (req, reply) =>
            ctx.cradle<ShoppingListsCradle>().requireCustomer(req, reply),
          resolveCustomerContext: (req: FastifyRequest) =>
            ctx.cradle<ShoppingListsCradle>().customerContextResolver(req),
          // `specs/170-organization-roles/` — the route guards' port: a lazy
          // proxy resolving per call, behind a thunk. `organizations` is a
          // binding dependency already, and non-deactivatable.
          organizationPermissions: () => permissions,
          exposeShoppingListService: (service) => {
            ctx.cradle<ShoppingListsCradle>().shoppingListServiceSink(service);
          },
        }),
      )
      .singleton(),
  });

  /**
   * Eagerly provision a "Default" shopping list when a customer account is
   * created, whichever way (issue #2654: a private customer's too), so the list
   * exists immediately instead of only on first storefront read. `ensureDefault`
   * is idempotent, so a redundant event is harmless.
   *
   * It was a bare `eventBus.on` inside the route registrar, so a switched-off
   * `shopping_lists` still created rows in its own tables while every route that
   * could show them refused (issue #107).
   */
  ctx.subscribe(CUSTOMER_ACCOUNT_CREATED_EVENT, async (payload) => {
    const { customerAccountId, organizationId } = payload as {
      customerAccountId: string;
      organizationId: string;
    };
    await ctx
      .cradle<ShoppingListsCradle>()
      .shoppingListService.ensureDefault({ customerAccountId, organizationId });
  });

  // Issue #3111 — the basket saves a line to a list and takes a list in, in every composition. A contribution
  // hook, without a presence probe: `carts` asks at every use.
  const cartShoppingLists = createCartShoppingLists(() => ctx.cradle<ShoppingListsCradle>().shoppingListService);
  ctx.onBoot(() => {
    lazyPort<CartShoppingListRegistryPort>(ctx, 'cartShoppingListRegistry').register('shopping_lists', cartShoppingLists);
  });

  // `specs/192-organization-merge/` T051 — this module's part of an
  // Organization merge, under the key its manifest declares.
  ctx.merge.participate(
    'organization',
    'shopping-lists',
    new ShoppingListOrganizationMergeParticipant({
      emFactory: () => ctx.cradle<ShoppingListsCradle>().emFactory(),
      commandBus: { run: (command) => ctx.cradle<{ commandBus: CommandBus }>().commandBus.run(command) },
    }),
  );

  ctx.routes(async (app) => {
    await ctx.cradle<ShoppingListsCradle>().shoppingLists(app);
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
  ShoppingListItem,
  ShoppingList,
];

/**
 * The service type the `shoppingListServiceSink` contribution carries.
 *
 * The root receives the instance this module builds and hands it to `carts`'
 * conversion bridge, so it has to name the shape. A relative specifier into a
 * package's internal file is TS6059 under `backend/tsconfig.build.json`'s
 * `rootDir`, `import type` included, so the name has to be on the published
 * subpath.
 */
export type { ShoppingListService } from './services/shopping-list-service.js';

