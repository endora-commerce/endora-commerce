import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import {
  CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT,
  CUSTOMER_ACCOUNT_ORGANIZATION_ROLE_CHANGED_EVENT,
  createProductTaxRateResolver,
  storefrontPagePathFor,
  type CustomerAccountOrganizationChangedEvent,
  type CustomerAccountOrganizationRoleChangedEventV1,
  type OrganizationPermissionPort,
} from '@endora-commerce/contracts';
import type {
  CartAnonymizationPort,
  CartQueryPort,
  CartReadPort,
  CartWritePort,
  CatalogGalleryPort,
  CatalogProductAvailabilityPort,
  CatalogProductUrlKeyReadPort,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  CartShoppingListRegistryPort,
  CustomerSignInStepRegistryPort,
  EmailDefaultsRegistryPort,
  LinePricesPort,
  ListingPricePort,
  OrderQuoteSourcePort,
  ProductDisplayModePort,
  InventoryOrderabilityPort,
  OrganizationDetailsPort,
  RelatedPayerPolicyPort,
  OrganizationTaxProfilePort,
  ProductTaxRateResolver,
  PromotionApplyPort,
  PromotionCodePort,
  QuoteRequestReadPort,
  RfqCustomerPort,
  TaxServicePort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import type { CartPlacementApplyPort } from '../ports/index.js';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { createStorefrontAddressResolver, currentSalesChannel, effectiveState, lazyPort } from '@endora-commerce/platform/kernel';
import { providePricingSubjectResolver } from '@endora-commerce/platform/http';
import type { OrganizationReadPort } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory, RequireCustomerGuard } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort } from '@endora-commerce/platform/kernel';
import type { SettingsReadPort } from '@endora-commerce/platform/kernel';
import { abandonmentSettingsReaders } from './services/cart-abandonment-settings.js';
import { CartQueryService } from './services/cart-query-service.js';
import { CartAnonymizationService } from './services/cart-anonymization-service.js';
import { CartPlacementApplyService } from './services/cart-placement-apply-port.js';
import { CartLinePricing } from './services/cart-line-pricing.js';
import { CartBuyingForService } from './services/cart-buying-for.js';
import { Cart as CartEntity } from './entities/cart.entity.js';
import { createCartReadPort, createCartWritePort } from './services/cart-read-port.js';
import { CartShoppingListRegistry } from './services/cart-shopping-list-registry.js';
import { CartService } from './services/cart-service.js';
import { CartLineStock } from './services/cart-line-stock.js';
import { CartUpsellService } from './services/cart-upsell-service.js';
import { CartCouponCheck } from './services/cart-coupon-check.js';
import { CartCouponService } from './services/cart-coupon-service.js';
import { connectionPoolMax, ConnectionTurns } from './services/connection-turns.js';
import { CartConversionService } from './services/cart-conversion-service.js';
import { CartAdminService } from './services/cart-admin-service.js';
import { CartAuditService } from './services/cart-audit-service.js';
import { CartApprovalLimitService } from './services/cart-approval-limit-service.js';
import { CartApprovalService } from './services/cart-approval-service.js';
import { createCartApprovalEmailDispatch } from './services/cart-approval-emails.js';
import {
  CART_APPROVAL_REQUESTED_DEFAULT,
  CART_APPROVAL_REQUESTED_EMAIL_CODE,
  CART_APPROVED_DEFAULT,
  CART_APPROVED_EMAIL_CODE,
  CART_REJECTED_DEFAULT,
  CART_REJECTED_EMAIL_CODE,
} from './email-templates/cart-approval-defaults.js';
import { CartOrganizationVisibilityService } from './services/cart-organization-visibility-service.js';
import { CartRecomputeCache } from './services/cart-recompute-cache.js';
import { CartPricingRecompute } from './services/cart-pricing-recompute.js';
import { CartAbandonmentWorker } from './services/cart-abandonment-worker.js';
import { startCartAbandonmentSweep } from './workers/cart-abandonment-sweep-worker.js';
import { createGuestBasketMergeStep } from './services/guest-basket-merge-step.js';
import { registerCartRoutes, type CartsDeps } from './routes.js';
import { registerCartsAdminRoutes } from './routes.admin.js';
import { registerCartsOrganizationRoutes } from './routes.organization.js';
import { CartAuditEntry } from './entities/cart-audit-entry.entity.js';
import { CartItem } from './entities/cart-item.entity.js';
import { Cart } from './entities/cart.entity.js';
import { CartApprovalLimit } from './entities/cart-approval-limit.entity.js';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { z } from 'zod';
import {
  CARTS_MERGE_PARTICIPATION_KEY,
  CartOrganizationMergeParticipant,
} from './merge/organization-merge-participant.js';

/**
 * `carts` — the module that owned 4593 lines and registered none of them
 * (feature 072, wave 3, T136).
 *
 * Every service here was constructed inside `orders/plugin.ts`, and most of them
 * **conditionally**: `options.auditLogService ? new CartAuditService(…) :
 * undefined`, and so on down a chain where each `undefined` disabled the next
 * thing. That made feature availability a function of which arguments a
 * composition root happened to pass, which is the defect T141's task text names
 * for `orders` and which `languages` produced in wave 1 as a live bug.
 *
 * The stake was not theoretical. Without `CartRecomputeCache` there is no
 * `CartPricingRecompute`, so every full-cart read returns the snapshotted
 * `unit_price` instead of a re-resolved engine price. Without `CartAuditService`
 * there is no `CartApprovalService`, so the organization approval routes never
 * registered at all — the route *surface* was a function of arguments, the same
 * finding `shopping_lists` produced in T133.
 *
 * All thirteen registrations are unconditional now. `auditLogService` and
 * `redis` are kernel-owned names, so there is nothing left to branch on.
 *
 * **`cartService` is a port, and the outward edge is a different one.** Four
 * modules read the cart service — `orders`, `shopping_lists`, `quick_order` and
 * this module's own routes — and all four sit downstream in the manifest graph,
 * so it is an ordinary `providePort`. What points *outward* is
 * `pushLineToShoppingList` / `appendShoppingListToCart`: `carts` reaching into
 * `shopping_lists`, which cannot be a port because `shopping_lists → orders →
 * carts` would close a cycle. That is {@link CartsCradle.cartShoppingListBridge}
 * — a contribution point **this module owns**, defaulted to the module that
 * registered itself in `cartShoppingListRegistry` (issue #3111), and to a refusal
 * naming the absent module when none did.
 *
 * The `RfqService` `Proxy` that lived in `orders/plugin.ts` is gone with it:
 * it existed only to late-bind a service that `quote_requests` has provided as
 * a real port since T132.
 *
 * The two abandonment settings are read here, through the settings port, rather
 * than resolved by each root. They are `carts.abandonment.*` — this module's own
 * knobs — and the identical try/catch-to-default stood in both compositions.
 */

/**
 * How this composition reaches `shopping_lists`, which `carts` may not import.
 *
 * Both shapes are taken from the route module's own option types rather than
 * restated, so a change there is a type error here instead of a drift.
 */
export interface CartShoppingListBridge {
  readonly pushLineToShoppingList: NonNullable<CartsDeps['pushLineToShoppingList']>;
  readonly appendShoppingListToCart: NonNullable<CartsDeps['appendShoppingListToCart']>;
}

/** What `carts` resolves from the container, and the names it owns. */
export interface CartsCradle {
  readonly cartConnectionTurns: ConnectionTurns;
  readonly commandBus: CommandBus;
  readonly emFactory: () => EntityManager;
  readonly auditLogService: AuditPort;
  readonly redis: Redis;
  readonly requireAdmin: RequireAdminFactory;
  /** A port `auth` provides — read per request, never captured. */
  readonly requireCustomer: RequireCustomerGuard;
  readonly settingsReadPort: SettingsReadPort;
  /** The deployment's storefront, for a channel without its own **Storefront URL**. */
  readonly storefrontBaseUrl: string;
  /**
   * Feature 075, Phase C — the six ports every service here used to reach by
   * importing another module's class or entity. Each is a contract type from
   * `@endora-commerce/contracts`, never the provider's class, and each is resolved lazily
   * by a string literal so a switched-off owner answers at the call.
   */
  readonly pricingService: LinePricesPort;
  readonly promotionService: PromotionApplyPort;
  readonly promotionCodePort: PromotionCodePort;
  readonly rfqService: RfqCustomerPort;
  readonly quoteRequestReadPort: QuoteRequestReadPort;
  readonly catalogProductReadPort: CatalogProductReadPort;
  readonly customerAccountReadPort: CustomerAccountReadPort;
  readonly organizationDetailsPort: OrganizationDetailsPort;
  /** Root-shaped: production reads `request.actor`, the harness `request.testActor`. */
  readonly cartActorResolver: CartsDeps['resolveCartActor'];
  /**
   * The tenancy read port (T138). Was `organizationTransactGuard`, a closure
   * each root wrote over `OrganizationContextService` — and which the harness
   * registered as `async () => undefined`, so feature 026's rule that an
   * unapproved Organization may not transact was enforced in production and by
   * no test at all.
   */
  readonly organizationReadPort: OrganizationReadPort;
  /** Contribution point: by default the module registered in `cartShoppingListRegistry`. */
  readonly cartShoppingListBridge: CartShoppingListBridge;
  /** Contribution point: absent means the sweep flips status and sends nothing. */
  readonly cartAbandonmentNotifier:
    | ConstructorParameters<typeof CartAbandonmentWorker>[0]['dispatchNotification']
    | undefined;
  /**
   * `transactional_emails`' late-bound sender, read per send (issue #651). It
   * answers `undefined` until that module has announced it.
   */
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
  readonly cartService: CartService;
  readonly cartAuditService: CartAuditService;
  readonly cartApprovalService: CartApprovalService;
  readonly cartApprovalLimitService: CartApprovalLimitService;
  readonly cartPlacementApplyService: CartPlacementApplyService;
  readonly cartRecomputeCache: CartRecomputeCache;
  readonly cartAbandonmentWorker: CartAbandonmentWorker;
  /**
   * Whether this process runs queue consumers (Principle X) — the platform's
   * one module-agnostic answer, `false` in the test kit.
   */
  readonly processRunsWorkers: boolean;
  /**
   * The connection a module may build a BullMQ queue on. `undefined` is a
   * composition saying it wants no queues, and the abandonment sweep's
   * consumer is then not built.
   */
  readonly moduleQueueRedis: Redis | undefined;
}

/**
 * `organization_role.permissions_changed.v1`, as `organizations`'
 * `organization_role.update` Command announces it. The fields this module
 * reads, stated here because the event has no published type.
 */
interface OrganizationRolePermissionsChangedPayload {
  readonly organizationId: string;
  readonly roleId: string;
  readonly added?: readonly string[];
  readonly removed?: readonly string[];
}

export function registerModule(ctx: ModuleContext): void {
  // `specs/182-related-payers/` research R-4 — the one pricing-subject contributor: a signed-in
  // buyer whose active basket is on a payer's commercial terms sees the payer's prices on every
  // catalogue read of that channel (FR-115). Filtered by this module's presence at call time.
  providePricingSubjectResolver(
    'carts',
    (request, audience) => pricingSubjectOf(ctx, request, audience.organizationId),
    () => effectiveState.isPresent('carts'),
  );
  // Issue #3111 — `shopping_lists` registers itself at boot, in every composition.
  const shoppingListRegistry = new CartShoppingListRegistry((moduleId) => effectiveState.isPresent(moduleId));
  ctx.di.providePort<CartShoppingListRegistryPort>(
    'cartShoppingListRegistry',
    ctx.asFunction((): CartShoppingListRegistryPort => shoppingListRegistry).singleton(),
  );
  ctx.di.register({
    // Contribution point, defaulted to the module that registered itself as the owner of the lists.
    cartShoppingListBridge: ctx
      .asFunction((): CartShoppingListBridge => shoppingListRegistry.bridge)
      .singleton(),

    // Contribution point: a deployment with no outbound mail flips the cart's
    // status and sends nothing, which is a coherent state.
    cartAbandonmentNotifier: ctx
      .asFunction((): CartsCradle['cartAbandonmentNotifier'] => undefined)
      .singleton(),

    cartRecomputeCache: ctx
      .asFunction(({ redis }: CartsCradle) => new CartRecomputeCache(redis))
      .singleton(),

    cartAuditService: ctx
      .asFunction(
        ({ auditLogService }: CartsCradle) => new CartAuditService(auditLogService),
      )
      .singleton(),

    cartApprovalLimitService: ctx
      .asFunction(
        ({ emFactory, commandBus }: CartsCradle) =>
          new CartApprovalLimitService(emFactory, commandBus, {
            linePricing: new CartLinePricing(
              lazyPort<LinePricesPort>(ctx, 'pricingService'),
              lazyPort<ProductDisplayModePort>(ctx, 'productDisplayModePort'),
              lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            ),
            catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            taxRates: productTaxRatesOf(ctx),
            // Without the approval service: only the promotions are asked, nothing is written.
            promotions: couponServiceOf(ctx, emFactory),
          }),
      )
      .singleton(),

    cartApprovalService: ctx
      .asFunction(
        ({ emFactory, cartAuditService, commandBus, cartApprovalLimitService }: CartsCradle) =>
          new CartApprovalService(
            emFactory,
            cartAuditService,
            // `specs/170-organization-roles/` — approval is the buyer's
            // `carts.order_without_approval`; the cascade asks who holds it.
            lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
            lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            lazyPort<OrderQuoteSourcePort>(ctx, 'orderQuoteSourcePort'),
            lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
            // Issue #2474 — submit, approve and reject run as Commands.
            commandBus,
            (message, context) => ctx.log.warn(context, message),
            // Issue #651 — the submit / approve / reject e-mails. The service
            // calls them after its flush and absorbs what they raise, so a
            // message that does not go out never fails the transition.
            createCartApprovalEmailDispatch({
              sender: () => ctx.cradle<CartsCradle>().transactionalEmailSenderAccessor(),
              customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
              organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
              // FR-033 — the "submitted" e-mail goes to the holders of `carts.approve`.
              permissions: lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
              channelById: (salesChannelId) =>
                lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').getById(salesChannelId),
              // Issue #3372 — the button's address: the store's own storefront, in the message's language.
              storefrontPage: async (salesChannelId, path, language) => {
                const cradle = ctx.cradle<CartsCradle>();
                const [base, channel] = await Promise.all([
                  createStorefrontAddressResolver(
                    (channelId) => cradle.settingsReadPort.get('sales_channels.storefront_url', channelId, z.string()),
                    cradle.storefrontBaseUrl,
                  )(salesChannelId),
                  salesChannelId
                    ? lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').getById(salesChannelId)
                    : null,
                ]);
                return `${base}${storefrontPagePathFor({ path, channel, requestedLanguage: language })}`;
              },
              log: (message, context) => ctx.log.warn(context, message),
            }),
            couponCheckOf(ctx),
            cartApprovalLimitService,
          ),
      )
      .singleton(),

    cartAbandonmentWorker: ctx
      .asFunction(
        ({ emFactory, cartAuditService }: CartsCradle) =>
          new CartAbandonmentWorker({
            emFactory,
            cartAuditService,
            /**
             * This module's own settings, read through the port it holds — the
             * identical try/catch-to-default stood in both roots before T136,
             * and in the ops CLI until issue #54. It lives in one file now
             * (`services/cart-abandonment-settings.ts`), which also carries the
             * D-41/D-43 history of what these two reads used to get wrong.
             *
             * The thunk is what keeps the port read lazy: a gate captured into
             * this singleton would keep answering after `settings` is switched
             * off.
             */
            ...abandonmentSettingsReaders(
              () => ctx.cradle<CartsCradle>().settingsReadPort,
            ),
            dispatchNotification: async (input): Promise<void> => {
              await ctx.cradle<CartsCradle>().cartAbandonmentNotifier?.(input);
            },
          }),
      )
      .singleton(),
  });

  ctx.di.providePort(
    'cartService',
    ctx
      .asFunction(
        ({ emFactory, commandBus, cartRecomputeCache }: CartsCradle) =>
          new CartService(
            emFactory,
            lazyPort<LinePricesPort>(ctx, 'pricingService'),
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            lazyPort<ProductDisplayModePort>(ctx, 'productDisplayModePort'),
            lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
            // Issue #2474 — every line write runs as a Command.
            commandBus,
            cartRecomputeCache,
            // Feature 163 (N2) — a named channel's default language, for the unit name.
            lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort'),
            // `specs/170-organization-roles/` PR-12 — the sign-in merge is
            // judged against the member's `carts.create`.
            lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
            lineStockOf(ctx),
          ),
      )
      .singleton(),
  );

  // ---------------------------------------------------------------------------
  // Feature 075, Phase P — the published surface.
  //
  // `cartService` above hands out the class, and five modules type themselves
  // against it. These three are what they rewire to: none carries a `Cart` or
  // a `CartItem` across the boundary, and `cartWritePort` adds the one
  // operation two of them were writing by hand — clear the customer's active
  // cart and seed it with these lines, which `orders`' reorder and
  // `quote_requests`' quote conversion each spelled out with `em.create(Cart,
  // …)` against this module's tables.
  // ---------------------------------------------------------------------------

  ctx.di.providePort<CartReadPort>(
    'cartReadPort',
    ctx.asFunction(({ emFactory, cartPlacementApplyService }: CartsCradle) =>
      createCartReadPort(emFactory, cartPlacementApplyService),
    ).singleton(),
  );

  ctx.di.providePort<CartWritePort>(
    'cartWritePort',
    ctx
      .asFunction(({ emFactory }: CartsCradle) =>
        createCartWritePort(
          emFactory,
          () => ctx.cradle<CartsCradle>().cartService,
          () => ctx.cradle<CartsCradle>().cartApprovalService,
        ),
      )
      .singleton(),
  );

  /**
   * The basket half of order placement, on the **caller's** `EntityManager`
   * (feature 080, T048; D-169).
   *
   * `orders` imported this module's `Cart` and `CartItem` classes for it until
   * T048 — a co-transactional seam D-78 point 2 ruled permanent and D-94.1
   * settled with `carts_completed_order_fk`. The constraint and the transaction
   * are unchanged; what moved is the four statements, to the module that owns
   * the two tables. `CartPlacementApplyPort` is declared in this module's
   * `ports/` directory rather than in `@endora-commerce/contracts`, because its
   * methods take a MikroORM `EntityManager` and FR-034 keeps that package free
   * of them.
   *
   * It sits beside `cartReadPort` rather than replacing it: that port is the
   * standalone read, on this module's own `EntityManager`, and `orders`' total
   * preview is its consumer. The doc block on `CartReadPort` predicted both
   * halves of this arrangement and asked whoever settled the escalation to
   * write the real consumer down; T048 is that settlement.
   */
  ctx.di.register({
    // One for the process: orders and conversions of a cart share the pool.
    cartConnectionTurns: ctx
      .asFunction(({ emFactory }: CartsCradle) => new ConnectionTurns(() => connectionPoolMax(emFactory)))
      .singleton(),
    cartPlacementApplyService: ctx
      .asFunction(
        ({ emFactory, cartApprovalService, cartApprovalLimitService, cartConnectionTurns }: CartsCradle) =>
          new CartPlacementApplyService(
            emFactory,
            new CartLinePricing(
              lazyPort<LinePricesPort>(ctx, 'pricingService'),
              lazyPort<ProductDisplayModePort>(ctx, 'productDisplayModePort'),
              lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            ),
            lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            // Issue #648 — placement refuses a basket that awaits approval,
            // judged by the owner's `carts.order_without_approval` (R-25).
            { permissions: lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort') },
            // A stored price brought up to date is a change an approval covers.
            cartApprovalService,
            couponCheckOf(ctx),
            cartApprovalLimitService,
            cartConnectionTurns,
          ),
      )
      .singleton(),
  });
  ctx.di.providePort<CartPlacementApplyPort>(
    'cartPlacementApplyPort',
    ctx.asFunction(({ cartPlacementApplyService }: CartsCradle) => cartPlacementApplyService).singleton(),
  );

  ctx.di.providePort<CartQueryPort>(
    'cartQueryPort',
    ctx.asFunction(({ emFactory }: CartsCradle) => new CartQueryService(emFactory)).singleton(),
  );

  // Issue #920 — this module's step in `customers`' anonymisation sweep: the
  // reasons operators and approvers wrote about the account's carts.
  ctx.di.providePort<CartAnonymizationPort>(
    'cartAnonymizationPort',
    ctx
      .asFunction(
        ({ emFactory, auditLogService }: CartsCradle) =>
          new CartAnonymizationService(emFactory, auditLogService),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CartsCradle>();
    const emFactory = cradle.emFactory;
    const resolveCartActor: CartsDeps['resolveCartActor'] = (req) =>
      ctx.cradle<CartsCradle>().cartActorResolver(req);
    // Lazily, even though the module owns this port: route *registration* runs
    // inside `buildServer` whatever the module's effective state is, so reading
    // the gate here — through the cradle alias above, which is how it stayed
    // invisible to `check-port-dependencies` — would stop the next start
    // instead of stopping the routes (D-40).
    const cartService = lazyPort<CartService>(ctx, 'cartService');

    const requireCustomer: RequireCustomerGuard = (req) =>
      ctx.cradle<CartsCradle>().requireCustomer(req);

    // `specs/170-organization-roles/` — the route guards' port, read per
    // request through this thunk and never captured (contracts §5 item 1).
    const organizationPermissions = (): OrganizationPermissionPort =>
      lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort');

    const cartCouponService = couponServiceOf(ctx, emFactory, cradle.cartApprovalService);
    // One chain names the buyer for the basket's lines and for its up-sells (issue #3195).
    const cartLinePricing = new CartLinePricing(
      lazyPort<LinePricesPort>(ctx, 'pricingService'),
      lazyPort<ProductDisplayModePort>(ctx, 'productDisplayModePort'),
      lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
    );
    await registerCartRoutes(app, {
      emFactory,
      cartLinePricing,
      listingPrices: lazyPort<ListingPricePort>(ctx, 'pricingService'),
      resolveCartActor,
      requireCustomer,
      organizationPermissions,
      cartService,
      lineStock: lineStockOf(ctx),
      catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
      catalogAvailability: lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
      // Feature 163 (T113a, R28) — basket and up-sell links use the effective key.
      catalogUrlKeys: lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
      // Issue #3799 — the picture of each line.
      catalogGallery: lazyPort<CatalogGalleryPort>(ctx, 'galleryService'),
      cartUpsellService: new CartUpsellService(
        emFactory,
        lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
        lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
        lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
      ),
      cartCouponService,
      cartConversionService: new CartConversionService(
        emFactory,
        cartService,
        lazyPort<RfqCustomerPort>(ctx, 'rfqService'),
        lazyPort<QuoteRequestReadPort>(ctx, 'quoteRequestReadPort'),
        lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
        lazyPort<SalesChannelMembershipPort>(ctx, 'salesChannelMembershipPort'),
        cradle.cartConnectionTurns,
      ),
      // Issue #168 — the read prices through the chain placement charges by.
      cartPricingRecompute: new CartPricingRecompute(
        emFactory,
        cartLinePricing,
        cradle.cartRecomputeCache,
        lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
      ),
      // Issue #436 — the read answers the cart's VAT per rate, from the rates
      // placement resolves: `organizations`' tax profile and `taxes`' rules.
      // `specs/182-related-payers/` FR-110 — *Buying for*, through `related_payers`' policy
      // (`degrades-without`): absent, no payer can be named and a payer's-terms cart returns to
      // the buyer's own prices on its next read (FR-116).
      cartBuyingFor: buyingForRoutes(ctx, emFactory, cradle.cartRecomputeCache),
      cartTaxRates: productTaxRatesOf(ctx),
      assertOrganizationCanTransact: async (organizationId) => {
        await ctx.cradle<CartsCradle>().organizationReadPort.assertCanTransact(organizationId);
      },
      cartApprovalPolicy: (cartId, buyer) => cradle.cartApprovalService.submissionRequired(cartId, buyer),
      pushLineToShoppingList: (input) =>
        ctx.cradle<CartsCradle>().cartShoppingListBridge.pushLineToShoppingList(input),
      appendShoppingListToCart: (input) =>
        ctx.cradle<CartsCradle>().cartShoppingListBridge.appendShoppingListToCart(input),
    });

    // Registered unconditionally. Before T136 these two mounted only when the
    // chain of optional arguments happened to reach them, so an approval or
    // admin surface could be absent with nothing saying so; the module's own
    // activation control is the intentional gate now.
    await registerCartsOrganizationRoutes(app, {
      emFactory,
      resolveCartActor,
      requireCustomer,
      organizationPermissions,
      cartService,
      cartApprovalService: cradle.cartApprovalService,
      cartApprovalLimits: cradle.cartApprovalLimitService,
      customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
      catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
      cartPromotions: cartCouponService,
      taxRates: productTaxRatesOf(ctx),
      visibilityService: new CartOrganizationVisibilityService(
        emFactory,
        lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
      ),
    });

    await registerCartsAdminRoutes(app, {
      requireAdmin: cradle.requireAdmin,
      cartApprovalLimits: cradle.cartApprovalLimitService,
      organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
      cartAdminService: new CartAdminService(
        emFactory,
        lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
        lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
        lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
        // Issue #2474 — `reject` runs as the `cart.admin_rejected` Command.
        cradle.commandBus,
        lazyPort<PromotionApplyPort>(ctx, 'promotionService'),
        // Issue #1350 — the rates the buyer's cart read resolves, for the gross discount.
        productTaxRatesOf(ctx),
      ),
      resolveAdminUserId: (req: FastifyRequest): string | null => {
        const prodActor = (req as { actor?: { kind?: string; adminUserId?: string } }).actor;
        if (prodActor?.kind === 'admin' && prodActor.adminUserId) return prodActor.adminUserId;
        const testActor = (req as { testActor?: { kind?: string; adminUserId?: string } })
          .testActor;
        if (testActor?.kind === 'admin' && testActor.adminUserId) return testActor.adminUserId;
        return null;
      },
    });
  });

  // The clock of the abandonment sweep (issue #1119): a Job Scheduler and its
  // consumer — see `workers/cart-abandonment-sweep-worker.ts`. `ctx.worker`
  // applies `defineModuleWorker('carts', …)`, which is what stops the consumer
  // with the module: while `carts` is off, no tick runs.
  //
  // Attached in a routes body rather than at registration for the reason every
  // worker in the tree is: this is where `app.log` exists, and a
  // `BACKEND_ROLE=worker` process reaches it. Built only where the host says
  // this process consumes queues and offers a connection to build one on; the
  // shared test server says neither, and drives `sweep()` directly.
  ctx.routes(async (app) => {
    const cradle = ctx.cradle<CartsCradle>();
    await startCartAbandonmentSweep({
      processRunsWorkers: cradle.processRunsWorkers,
      moduleQueueRedis: cradle.moduleQueueRedis,
      sweep: cradle.cartAbandonmentWorker,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });
  });

  /**
   * FR-034 — the approval cascade (`specs/170-organization-roles/`,
   * `contracts/commands-audit-events.md` §4; research R-25). `organizations`
   * and `customer_accounts` announce a role's grants changing and a member's
   * role changing on commit; a role or a member gaining
   * `carts.order_without_approval` returns the affected `pending` carts to
   * `not_required` through this module's own audited transition. A lost event
   * costs presentation only: placement judges the permission itself.
   */
  ctx.subscribe('organization_role.permissions_changed.v1', async (payload) => {
    const event = payload as unknown as OrganizationRolePermissionsChangedPayload;
    if (!event.added?.includes('carts.order_without_approval')) return;
    await ctx
      .cradle<CartsCradle>()
      .cartApprovalService.onRoleGainedOrderWithoutApproval(event.organizationId, event.roleId);
  });

  ctx.subscribe(CUSTOMER_ACCOUNT_ORGANIZATION_ROLE_CHANGED_EVENT, async (payload) => {
    const event = payload as unknown as CustomerAccountOrganizationRoleChangedEventV1;
    await ctx.cradle<CartsCradle>().cartApprovalService.onMemberRoleChanged(event);
  });

  // Issue #3375 — an account that left an Organization takes its open approval request back.
  ctx.subscribe(CUSTOMER_ACCOUNT_ORGANIZATION_CHANGED_EVENT, async (payload) => {
    const event = payload as unknown as CustomerAccountOrganizationChangedEvent;
    await ctx.cradle<CartsCradle>().cartApprovalService.onMemberLeftOrganization(event);
  });

  /**
   * The default subject and body of the three cart-approval e-mails this
   * module declares in its manifest (issue #651) — a **contribution** hook,
   * as every module that owns a transactional e-mail registers its own.
   *
   * `ctx.onBoot` rather than a registration: the registry is read once, by
   * `transactional_emails`' boot reconciler inside its plugin body, which runs
   * after every boot hook.
   */
  ctx.onBoot(() => {
    const defaults = lazyPort<EmailDefaultsRegistryPort>(ctx, 'emailDefaultsPort');
    defaults.register(CART_APPROVAL_REQUESTED_EMAIL_CODE, CART_APPROVAL_REQUESTED_DEFAULT, 'carts');
    defaults.register(CART_APPROVED_EMAIL_CODE, CART_APPROVED_DEFAULT, 'carts');
    defaults.register(CART_REJECTED_EMAIL_CODE, CART_REJECTED_DEFAULT, 'carts');
  });

  // Issue #3096 — a sign-in merges the guest basket, in every composition. A contribution hook, without a
  // presence probe: the registry asks at every sign-in.
  const guestBasketMergeStep = createGuestBasketMergeStep(lazyPort<CartService>(ctx, 'cartService'));
  ctx.onBoot(() => {
    lazyPort<CustomerSignInStepRegistryPort>(ctx, 'customerSignInStepRegistry').register(guestBasketMergeStep);
  });
  /**
   * `specs/192-organization-merge/` T043 — this module's part of an
   * Organization merge: the loser's carts and carts *Buying for* it move to the
   * survivor in the `records` phase, through `cart.merge_reassign`; each moved
   * cart's recompute cache is dropped after the commit, so it is repriced on its
   * next read. Registration only; the platform's runner calls it.
   */
  ctx.merge.participate(
    'organization',
    CARTS_MERGE_PARTICIPATION_KEY,
    new CartOrganizationMergeParticipant({
      emFactory: () => ctx.cradle<CartsCradle>().emFactory(),
      commandBus: () => ctx.cradle<CartsCradle>().commandBus,
      reprice: (cartId) => ctx.cradle<CartsCradle>().cartRecomputeCache.invalidate(cartId),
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
 * which is the third source of `check:module-boundary`'s `table→owner` map and
 * the package pass of `check-entity-tenant-classification`. A missing array is
 * answered with `[]` — zero entities registered, no error anywhere.
 */
export const entities = [
  CartAuditEntry,
  CartItem,
  Cart,
  CartApprovalLimit,
];

/** Whether a cart's coupon still counts: one rule for the cart read, the approver's decision and placement. */
function couponCheckOf(ctx: ModuleContext): CartCouponCheck {
  return new CartCouponCheck(
    lazyPort<PromotionCodePort>(ctx, 'promotionCodePort'),
    productTaxRatesOf(ctx),
    lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
    {
      customerAccounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
      organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
    },
  );
}

/** Each product class' VAT rate for a buyer, as placement resolves it. */
function productTaxRatesOf(ctx: ModuleContext): ProductTaxRateResolver {
  return createProductTaxRateResolver({
    taxProfiles: lazyPort<OrganizationTaxProfilePort>(ctx, 'organizationTaxProfilePort'),
    taxes: lazyPort<TaxServicePort>(ctx, 'taxService'),
  });
}

/** The cart's coupon and promotions; `approval` is what its writes re-arm. */
function couponServiceOf(
  ctx: ModuleContext,
  emFactory: () => EntityManager,
  approval?: CartApprovalService,
): CartCouponService {
  return new CartCouponService(
    emFactory,
    lazyPort<PromotionApplyPort>(ctx, 'promotionService'),
    lazyPort<PromotionCodePort>(ctx, 'promotionCodePort'),
    lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
    lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
    couponCheckOf(ctx),
    approval,
  );
}

/** `inventory` is `degrades-without`: its presence is asked in front of the port, at every call. */
function lineStockOf(ctx: ModuleContext): CartLineStock {
  return new CartLineStock({
    isPresent: () => effectiveState.isPresent('inventory'),
    orderability: lazyPort<InventoryOrderabilityPort>(ctx, 'inventoryOrderabilityPort'),
    organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
  });
}

/** The policy port while `related_payers` is present, else `null` (`degrades-without`). */
function relatedPayerPolicy(ctx: ModuleContext): RelatedPayerPolicyPort | null {
  return effectiveState.isPresent('related_payers')
    ? lazyPort<RelatedPayerPolicyPort>(ctx, 'relatedPayerPolicyPort')
    : null;
}

function buyingForRoutes(
  ctx: ModuleContext,
  emFactory: () => EntityManager,
  cache: { invalidate(cartId: string): Promise<void> },
) {
  const service = new CartBuyingForService({
    emFactory,
    policy: () => relatedPayerPolicy(ctx),
    linePricing: new CartLinePricing(
      lazyPort<LinePricesPort>(ctx, 'pricingService'),
      lazyPort<ProductDisplayModePort>(ctx, 'productDisplayModePort'),
      lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
    ),
    catalogProducts: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
    invalidate: (cartId) => cache.invalidate(cartId),
    approval: {
      writeContents: (...args) => ctx.cradle<CartsCradle>().cartApprovalService.writeContents(...args),
    },
  });
  return {
    set: service.set.bind(service),
    resetIfUnusable: service.resetIfUnusable.bind(service),
    stillUsable: service.stillUsable.bind(service),
    available: () => effectiveState.isPresent('related_payers'),
    payerName: async (organizationId: string) =>
      (await lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort').findById(organizationId))?.name ?? '',
  };
}

/**
 * Research R-4 decision 4 — free for an Organization with no payer's-terms link: the policy
 * answers that from its per-process cache, before any read of the basket. With one, the active
 * basket's *Buying for* is read and re-vouched by the policy; anything unusable prices as the
 * buyer (the next cart read resets it, FR-116).
 */
async function pricingSubjectOf(
  ctx: ModuleContext,
  request: FastifyRequest,
  buyerOrganizationId: string | null,
): Promise<string | null> {
  const actor = request.actor as { kind?: string; customerAccountId?: string } | undefined;
  const salesChannelId = currentSalesChannel()?.id;
  if (!buyerOrganizationId || actor?.kind !== 'customer' || !actor.customerAccountId || !salesChannelId) return null;
  const policy = relatedPayerPolicy(ctx);
  if (!policy || !(await policy.hasPayerTermsLinks(buyerOrganizationId, salesChannelId))) return null;
  const em = ctx.cradle<{ emFactory: () => EntityManager }>().emFactory();
  const cart = await em.findOne(
    CartEntity,
    {
      customerAccountId: actor.customerAccountId,
      // Issue #3375 — a payer chosen in an Organization the buyer has left prices nothing.
      organizationId: buyerOrganizationId,
      salesChannelId,
      status: 'active',
      buyingForTerms: 'payer',
    },
    { fields: ['id', 'buyingForOrganizationId'] },
  );
  const payer = cart?.buyingForOrganizationId ?? null;
  if (!payer) return null;
  try {
    const priced = await policy.pricingContext(
      { buyerOrganizationId, customerAccountId: actor.customerAccountId, salesChannelId },
      payer,
    );
    return priced?.organizationId ?? null;
  } catch {
    return null;
  }
}
