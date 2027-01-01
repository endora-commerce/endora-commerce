import type { EntityManager } from '@mikro-orm/postgresql';
import type { FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type {
  AdminI18nTranslatePort,
  AdminProductVisibilityPort,
  Actor,
  AddressReadPort,
  AddressServicePort,
  AdminRolePort,
  AdminUserReadPort,
  CartReadPort,
  CartWritePort,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CatalogProductUrlKeyReadPort,
  CreditAvailabilityReadPort,
  CreditLimitReadPort,
  CustomerAccountReadPort,
  CustomFieldCarryPort,
  CustomFieldCarryReceiverPort,
  CustomFieldListFilterPort,
  DeliveryMethodReadPort,
  EmailDefaultsRegistryPort,
  InventoryFulfilmentPlanningPort,
  InventoryStockReadPort,
  PermissionReadPort,
  InvoicePdfPort,
  InvoiceReadPort,
  OrderTransferDetailsPort,
  WithdrawalFunctionReadPort,
  OrderCommandPort,
  OrderExternalReferencePort,
  OrderListPort,
  OrderPlacementPort,
  OrderQuoteSourcePort,
  OrderEmailLanguagePort,
  OrderReadPort,
  OrderRecord,
  OrderStatusAnnouncePort,
  OrganizationDetailsPort,
  OrganizationPermissionPort,
  OrganizationRestrictionPort,
  RelatedPayerPolicyPort,
  OrderAmountDueReadPort,
  PaidOrderReadPort,
  PaymentEmailRendererPort,
  PaymentReadPort,
  ReturnRefundReadPort,
  PaymentMethodReadPort,
  QuoteRequestReadPort,
  PromptActionToolRegistryPort,
  AdminSearchProviderRegistryPort,
  TaxServicePort,
  ProductDisplayModePort,
  SalesChannelAttributionRegistryPort,
  SettingNoticeRegistryPort,
  SettingWriteValidatorRegistryPort,
  ShippingEmailRendererPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import type { CustomerAccountAnonymizedEventV1, KeptDataRetentionPort } from '@endora-commerce/contracts';
import { CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, createProductTypeRateReader, ERROR_CODES, SALES_CHANNEL_TIME_ZONE_SETTING, salesChannelTimeZoneFor, storefrontPagePathFor } from '@endora-commerce/contracts';
import { createMinOrderValueValidator } from './services/min-order-value-write-validator.js';
/**
 * Two owners' own published interfaces, each on that owner's `./ports` subpath
 * (D-169/D-171, layout contract R8).
 *
 * The `lazyPort` calls below used to read
 * `lazyPort<OrdersCradle['creditLimitService']>(ctx, 'creditLimitService')` and
 * `lazyPort<OrdersCradle['promotionUsageFinalizer']>(ctx, 'promotionUsageFinalizer')`
 * — an indexed access into this module's *own* cradle, which resolves through
 * `OrdersModuleOptions` and lands back on the same interface by a route nothing
 * states. AGENTS.md is explicit that the type argument must name the **owner's**
 * published contract: `lazyPort<T>` is an unchecked cast, so an argument that
 * reads its own module's shape verifies that this module is self-consistent and
 * never that the provider still satisfies anything.
 */
/**
 * The four neighbours' `EntityManager`-taking interfaces (feature 080, T048),
 * re-exported by `order-service.ts` so this module names each owner once. Same
 * rule as the two above and for the same reason: the type argument to
 * `lazyPort` must name the **owner's** published contract, never this module's
 * own shape.
 */
import type {
  CartPlacementApplyPort,
  InventoryReservationApplyPort,
  PaymentPlacementApplyPort,
} from './services/order-service.js';
import type { CreditLimitPort } from '@endora-commerce/mod-credit-limits/ports';
import type { PromotionUsageFinalizer } from '@endora-commerce/mod-promotions/ports';
import { HttpError } from '@endora-commerce/platform/http';
import type { AuditPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { EventBus } from '@endora-commerce/platform/events';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import {
  lazyEntityExtensionReads,
  lazyPort,
  type EntityExtensionReads,
  createStorefrontAddressResolver,
  deferRequireAdmin,
} from '@endora-commerce/platform/kernel';
import type { OrganizationReadPort } from '@endora-commerce/platform/kernel';
import type { RequireAdminFactory } from '@endora-commerce/platform/kernel';
import type { SalesChannelResolutionPort, SettingsReadPort } from '@endora-commerce/platform/kernel';
import type { OrderPaymentStatusApplyPort, OrderPaymentStatusLockPort } from '../ports/index.js';
import { commerceModule, type OrdersModuleOptions } from './plugin.js';
import { OrderAmountDueService } from './services/order-amount-due-service.js';
import type { OrderRefundMarkFacts } from './services/order-refund-mark-service.js';
import { OrderCustomFieldCarryReceiver } from './services/order-custom-field-carry-receiver.js';
import { PurchaseConversionService } from './services/purchase-conversion-service.js';
import { CheckoutDraftStore } from './services/checkout-draft-store.js';
import { registerCheckoutDraftRoutes } from './routes.checkout-draft.js';
import { emitOrderStatusAfter } from './events/order-status-events.js';
import { OrderPaymentStatusApplyService } from './services/order-payment-status-apply-port.js';
import { OrderPaymentStatusLockService } from './services/order-payment-status-lock-port.js';
import { orderEmailLanguage } from './services/order-email-language.js';
import { OrderReadService } from './services/order-read-port.js';
import { PaidOrderReadService } from './services/paid-order-read-port.js';
import { OrderReturnContextProvider } from './services/order-return-context.js';
import { OrderExternalReferenceService } from './services/order-external-reference-service.js';
import { registerOrderSalesChannelAttributions } from './services/sales-channel-attributions.js';
import type { OrderService } from './services/order-service.js';
import { orderListScopeFor, type OrderListService } from './services/order-list-service.js';
import type { OrderTransitionService } from './services/order-transition-service.js';
import type { OrderStatusGraphService } from './services/order-status-graph-service.js';
import { OrderCommandService } from './services/order-command-port.js';
import type { OrderCommentService } from './services/order-comment-service.js';
import { settleOrderStock } from './services/order-stock-settlement.js';
import { createOrderStockSettings, createSentStatusValidator, type OrderStockSettings } from './services/order-stock-settings.js';
import { createOrderTransitionEffectHandlers } from './services/order-transition-effect-handlers.js';
import { OrderTransitionEffectService } from './services/order-transition-effect-service.js';
import { OrderTransitionEffectRepairService } from './services/order-transition-effect-repair-service.js';
import { OrderStockSettlementPreviewService } from './services/order-stock-settlement-preview-service.js';
import { OrderStockSettlementApplyService } from './services/order-stock-settlement-apply-service.js';
import { OrderStockSettlement } from './entities/order-stock-settlement.entity.js';
import { OrderStockSettlementItem } from './entities/order-stock-settlement-item.entity.js';
import { OrderStockSettlementProduct } from './entities/order-stock-settlement-product.entity.js';
import { OrderPaymentSettlementEffectsService } from './services/order-payment-settlement-effects-port.js';
import type { OrderPaymentSettlementEffectsPort } from '../ports/index.js';
import { startTransitionEffectSweep } from './workers/transition-effect-sweep-worker.js';
import { StockSettlementQueueProducer, startStockSettlementWorker } from './workers/stock-settlement-worker.js';
import { registerStockSettlementRoutes, type StockSettlementQueue } from './routes.stock-settlement.js';
import { OrderStockSettlementReadService } from './services/order-stock-settlement-read-service.js';
import { createStockSettlementNotice } from './services/stock-settlement-notice.js';
import { settlementUpperBound } from './services/stock-settlement-orders.js';
import { ORDER_CONFIRMATION_DEFAULT } from './email-templates/order-confirmation.default.js';
import { ADMIN_CREATED_ORDER_DEFAULT, ORDER_COMMENT_DEFAULT, REORDER_CREATED_DEFAULT } from './email-templates/secondary-defaults.js';
import { ordersPromptTools } from './prompt-tools.js';
import { createOrderAdminSearchProvider } from './admin-search-provider.js';
import { orgConstraintFor, withSystemScope } from '@endora-commerce/platform/tenancy';
import { createOrderLineVisibility } from './services/admin-product-visibility.js';
import { effectiveState } from '@endora-commerce/platform/kernel';
import type { OrderConfirmationRenderers } from './email-templates/order-confirmation.js';
import {
  noCarrierShippingLineRenderer,
  noGatewayPaymentLineRenderer,
} from './email-templates/adapter-line-baselines.js';
import { OrderAppliedPromotion } from './entities/order-applied-promotion.entity.js';
import { OrderComment } from './entities/order-comment.entity.js';
import { OrderOverpaymentReturn } from './entities/order-overpayment-return.entity.js';
import { OrderItem } from './entities/order-item.entity.js';
import { OrderItemGroup } from './entities/order-item-group.entity.js';
import { OrderListSavedView } from './entities/order-list-saved-view.entity.js';
import { OrderPlacementIntent } from './entities/order-placement-intent.entity.js';
import { OrderKeptCustomerNote } from './entities/order-kept-customer-note.entity.js';
import { PUT_AWAY_CUSTOMER_NOTE_ACTION } from './commands/kept-customer-note.commands.js';
import { KeptCustomerNoteService } from './services/kept-customer-note-service.js';
import { KEPT_CUSTOMER_NOTE_SCOPE_REASON, startKeptCustomerNotes } from './workers/kept-customer-note-worker.js';
import { registerKeptCustomerNoteRoutes } from './routes.kept-customer-note.js';
import { OrderStatusTransition } from './entities/order-status-transition.entity.js';
import { OrderTransitionEffect } from './entities/order-transition-effect.entity.js';
import { OrderExternalReference } from './entities/order-external-reference.entity.js';
import { OrderStatus } from './entities/order-status.entity.js';
import { Order } from './entities/order.entity.js';
import { ORDER_MERGE_PARTICIPATION_KEY, OrderMergeParticipant } from './merge/organization-merge-participant.js';

/**
 * `orders` — forty options, twenty-seven of them optional, and nine settings
 * closures the harness mostly did not pass (feature 072, wave 4, T141).
 *
 * **Seven per-channel settings were wired in production and by no test.**
 * `commerceModule` takes nine `resolve…(salesChannelId)` closures; the harness
 * passed two. Each of the other seven is documented as *"Omit ⇒ <the feature is
 * off>"*, so their absence did not change a value — it removed a behaviour:
 *
 *   - `resolveMinOrderValue` — "Omit ⇒ no minimum", so the minimum-order-value
 *     checkout gate (feature 038 US3 / FR-035) was enforced in production and by
 *     nothing in the suite;
 *   - `resolveOrderConfirmationRecipients` — "Omit ⇒ none", so no test ever sent
 *     a confirmation to the configured recipients;
 *   - `resolveChannelFulfilmentStrategy` / `…WarehouseOrder` — omitted, placement
 *     falls back to the global strategy, so the sales-channel layer of the
 *     precedence chain was never exercised;
 *   - `resolveOrderBusinessIdPrefix` / `…Suffix` — per-channel order numbering,
 *     silently bare-numeric in every test;
 *   - `resolveReorderEnabled` — the reorder surface.
 *
 * All nine are this module's own settings and every closure was identical in
 * the roots that had it, so they are read here now, through the settings port,
 * so both compositions run the same code.
 *
 * Running the same code is not the same as reading a value back, and this note
 * used to claim the second (issue #62). `test/integration/orders/channel-settings.test.ts`
 * is where the seven are exercised: each is written to the channel a request
 * resolves to, through the admin write seam, and the behaviour observed over
 * HTTP — because a settings test that asserts a value the harness itself
 * hard-coded proves the harness rather than the read.
 *
 * **The three `expose…` sinks become ports.** `OrderService`,
 * `OrderListService` and `OrderTransitionService` are constructed inside the
 * plugin body, so they do not exist until route registration — which is why
 * they were handed out through callbacks into root-held mutable variables, and
 * why `quick_order`, `customers` and `prompt_actions` each read them through a
 * getter a root supplied. The module holds that binding itself now and provides
 * three accessors; the getters drain from `HOST_REGISTERED_PORTS` with them.
 * The accessor shape stays because the timing is real: an accessor resolved
 * before the plugin registers legitimately answers `null`.
 *
 * `assertOrganizationCanTransact` and the two organization allow-lists move
 * inside, composed from the same two halves every other consumer uses since
 * T138 — and, as there, without a `catch` around the port call.
 */

/** What `orders` resolves from the container, and the names it owns. */
export interface OrdersCradle {
  /** Issue #3938 — the notes of anonymized customers. */
  readonly keptCustomerNoteService: KeptCustomerNoteService;
  readonly emFactory: () => EntityManager;
  readonly eventBus: EventBus;
  readonly commandBus: CommandBus;
  readonly auditLogService: AuditPort;
  readonly settingsReadPort: SettingsReadPort;
  readonly storefrontBaseUrl: string;
  /**
   * The platform Redis connection, **not** `moduleQueueRedis`.
   *
   * `orders` builds no queue — its only use of Redis is the distributed lock
   * that makes concurrent external intakes with the same Idempotency-Key
   * resolve to one order (`order-api-intake-service.ts#acquireLock`, which
   * returns `null` and skips locking entirely when Redis is absent).
   *
   * T141 first wired this to `moduleQueueRedis`, which is the connection a
   * module may build a BullMQ *producer* on and which the harness sets to
   * `undefined` on purpose — "this composition wants no queues". That silently
   * removed the lock from every test, and the concurrent-duplicate case went
   * from asserting `intake_busy` to two intakes proceeding side by side. A lock
   * is not a queue, and the two names exist precisely so a composition can
   * refuse one without losing the other.
   */
  readonly redis: Redis;
  readonly requireAdmin: RequireAdminFactory;
  readonly requireCustomer: OrdersModuleOptions['requireCustomer'];
  readonly customerContextResolver: OrdersModuleOptions['resolveCustomerContext'];
  readonly customerOrganizationIdResolver: (req: FastifyRequest) => string | null;
  readonly cartWritePort: OrdersModuleOptions['cartWritePort'];
  readonly addressService: OrdersModuleOptions['addressService'];
  readonly customFieldValueService: NonNullable<OrdersModuleOptions['customFieldValues']>;
  readonly creditLimitService: NonNullable<OrdersModuleOptions['creditLimit']>;
  readonly pricingService: NonNullable<OrdersModuleOptions['pricingService']>;
  readonly promotionService: NonNullable<OrdersModuleOptions['promotionService']>;
  readonly promotionUsageFinalizer: NonNullable<OrdersModuleOptions['promotionUsageFinalizer']>;
  readonly rfqService: NonNullable<ReturnType<NonNullable<OrdersModuleOptions['getRfqService']>>>;
  /**
   * The published port rather than a hand-written shape (issue #124): the
   * resolver has an answer that carries no rate, and `tsc` must be able to say so.
   */
  readonly taxService: TaxServicePort;
  readonly salesChannelMembershipPort: NonNullable<OrdersModuleOptions['salesChannelMembership']>;
  /**
   * The two method modules' registrations, as the container holds them. The
   * options object below takes an accessor over each (feature 074, FR-024): a
   * cradle read written into a factory body resolves when the registration is
   * constructed, and a registration another module owns must not be frozen
   * there — it is a name whose owner an operator may switch off.
   *
   * `NonNullable<>` because the accessor answers `null` when the owner is not
   * effectively present (D-228), while the container name itself — when the
   * owner did register it — resolves to the registry.
   */
  readonly paymentAdapterRegistry: NonNullable<
    ReturnType<OrdersModuleOptions['paymentAdapterRegistry']>
  >;
  readonly shippingAdapterRegistry: NonNullable<
    ReturnType<OrdersModuleOptions['shippingAdapterRegistry']>
  >;
  readonly paymentOrderStatusRegistry: NonNullable<
    ReturnType<OrdersModuleOptions['paymentOrderStatusRegistry']>
  >;
  readonly requireBoundApiKey: NonNullable<OrdersModuleOptions['requireBoundApiKey']>;
  readonly emailMailer: NonNullable<OrdersModuleOptions['mailer']>;
  readonly organizationReadPort: OrganizationReadPort;
  readonly organizationRestrictionPort: OrganizationRestrictionPort;
  /** `transactional_emails`' own accessor since T120, late-bound by that module. */
  readonly transactionalEmailSenderAccessor: () => TransactionalEmailSender | undefined;
  /** Root-shaped, owner `auth`: which organizations a sales-rep admin may see. */
  /**
   * Which organizations a sales-rep admin may see, defaulted by this module
   * since `specs/117-instance-bring-up/` Phase 6 — see
   * `registerAdminScopeResolver` below. A root that answers differently still
   * contributes over it; the test harness does.
   */
  readonly ordersAdminScopeResolver: NonNullable<OrdersModuleOptions['resolveAdminOrdersScope']>;
  readonly orderServiceAccessor: () => OrderService | null;
  readonly orderListServiceAccessor: () => OrderListService | null;
  readonly orderTransitionServiceAccessor: () => OrderTransitionService | null;
  /** Issue #277 — the per-order claim on the GA4 `purchase` conversion. */
  readonly orderPurchaseConversion: PurchaseConversionService;
  /** Issue #3642 — the buyer's checkout choices kept after a refused placement, in Redis. */
  readonly checkoutDraftStore: CheckoutDraftStore;
  /**
   * The follow-ups an order transition owes — recorded with the status, run
   * after it commits, retried until they complete
   * (`specs/142-order-transition-atomicity/`).
   */
  readonly orderTransitionEffectService: OrderTransitionEffectService;
  /** Issue #3841 — `orders.stock.sent_status` and `orders.stock.consume_on_sent`. */
  readonly orderStockSettings: OrderStockSettings;
  readonly orderTransitionEffectRepairService: OrderTransitionEffectRepairService;
  readonly orderStockSettlementPreviewService: OrderStockSettlementPreviewService;
  readonly orderStockSettlementApplyService: OrderStockSettlementApplyService;
  readonly orderStockSettlementReadService: OrderStockSettlementReadService;
  readonly orderStockSettlementQueue: StockSettlementQueue;
  /**
   * Whether this process runs queue consumers (Principle X) — the platform's
   * one module-agnostic answer, `false` in the test kit.
   */
  readonly processRunsWorkers: boolean;
  /**
   * The connection a module may build a BullMQ queue on. A different name from
   * `redis` on purpose (see that field): `undefined` is a composition saying it
   * wants no queues, and the sweep worker is then not built.
   */
  readonly moduleQueueRedis: Redis | undefined;
  readonly orders: ReturnType<typeof commerceModule>;
  /**
   * Owned by `prompt_actions`: the assistant's tool catalogue. An ungated
   * registration this module pushes into once, from a boot hook — declared as a
   * `contributes-to` edge rather than a dependency (D-44).
   */
  readonly promptActionToolRegistry: PromptActionToolRegistryPort;
}

export function registerModule(ctx: ModuleContext): void {
  const cradle = (): OrdersCradle => ctx.cradle<OrdersCradle>();

  /**
   * The four services `commerceModule` hands out at route-registration time.
   * Held here rather than in a root variable — the binding is this module's
   * property, and the modules that read it should not depend on a composition
   * having remembered to wire a sink.
   *
   * The graph service joined them for the order lifecycle write another module
   * runs (`orderTransitionPort` in feature 085, `orderCommandPort` since): the
   * port has to know whether an edge exists and whether a status is terminal,
   * and the graph is cached in-process and invalidated only by the instance
   * that writes it — so it is this instance or a stale one.
   */
  const exposed: {
    orderService: OrderService | null;
    orderListService: OrderListService | null;
    orderTransitionService: OrderTransitionService | null;
    orderStatusGraphService: OrderStatusGraphService | null;
    /** `specs/186-aggregate-ports/` US4 — for `orderCommandPort.addComment`. */
    orderCommentService: OrderCommentService | null;
  } = {
    orderService: null,
    orderListService: null,
    orderTransitionService: null,
    orderStatusGraphService: null,
    orderCommentService: null,
  };

  /**
   * A published port answers a caller, so "the plugin has not registered yet"
   * has to be an error rather than a `null` the caller may forget to test.
   * 503 is the same status `quick_order` already produces from the null branch,
   * and the same one the module gate produces when `orders` is switched off —
   * which is right, because from a caller's side the two are the same fact.
   * The envelope code follows `quick_order`'s existing spelling rather than
   * introducing a sixth "unavailable" code for one branch.
   */
  const requireExposed = <T>(service: T | null, what: string): T => {
    if (service === null) {
      throw new HttpError(503, ERROR_CODES.NOT_FOUND, `Orders: ${what} is unavailable.`);
    }
    return service;
  };

  /**
   * One read of one of this module's own settings, scoped to the channel the
   * caller is on, degrading to the manifest default. The identical try/catch
   * stood in the production root nine times over.
   */
  const readSetting = async <T>(
    code: string,
    /** `null` = read it platform-wide; only the two business-ID affixes do. */
    salesChannelId: string | null,
    schema: Parameters<SettingsReadPort['get']>[2],
    fallback: T,
  ): Promise<T> => {
    try {
      return (await cradle().settingsReadPort.get(code, salesChannelId, schema)) as T;
    } catch {
      return fallback;
    }
  };

  /**
   * The order-confirmation e-mail's two adapter-rendered lines (feature 034
   * FR-016/FR-017, feature 035), resolved per send.
   *
   * `payments` and `shipments` each host a registry an adapter may push a
   * custom renderer into, and each publishes it as a gated port. Both declare
   * `orders` in their own `dependencies`, so declaring them here would close a
   * cycle `test/unit/db/module-graph.test.ts` fails on; and recording them in
   * `acknowledgedDependencies` — which drops the ordering and keeps the bind —
   * would make two deactivatable modules undeactivatable for as long as the
   * platform takes orders, because `orders` is non-deactivatable. A buyer who
   * paid on invoice must still get their confirmation.
   *
   * So both edges are `degrades-without`, and this is the presence check that
   * declaration obliges. It is asked at the send rather than at composition,
   * because an operator may flip either module between two orders.
   */
  /**
   * The two `inventory` ports the stock reservation runs on (D-94.4, issue
   * #188), as one accessor over one presence question.
   *
   * `inventory` is declared `degrades-without` in this module's manifest —
   * `stock_allocations_order_item_fk` obliges `inventory` to declare `orders`,
   * so the edge cannot be declared back, and an acknowledged edge would keep
   * the bind and make `inventory.enabled` a control no operator could use,
   * because this module is non-deactivatable. So presence is asked here, per
   * placement, and `order-service.ts` skips the reservation block whole on
   * `null`. Before D-94.4 there was no port and no question: four dynamic
   * imports and a knex join meant every placement wrote `inventory`'s tables
   * whatever the operator had chosen.
   */
  const inventoryPorts = (): {
    readonly stockRead: InventoryStockReadPort;
    readonly planning: InventoryFulfilmentPlanningPort;
    readonly reservationApply: InventoryReservationApplyPort;
  } | null =>
    effectiveState.isPresent('inventory')
      ? {
          stockRead: lazyPort<InventoryStockReadPort>(ctx, 'inventoryStockReadPort'),
          planning: lazyPort<InventoryFulfilmentPlanningPort>(
            ctx,
            'inventoryFulfilmentPlanningPort',
          ),
          // Feature 080, T048 — the reservation itself, on the placement
          // `EntityManager`. A third name under the same presence question,
          // because there is one answer to it: with `inventory` off the whole
          // block is skipped, and two accessors would have let half of it run.
          reservationApply: lazyPort<InventoryReservationApplyPort>(
            ctx,
            'inventoryReservationApplyPort',
          ),
        }
      : null;

  /** The order's page in the shop it was placed in; `null` when the address cannot be read. */
  const orderPageUrl = async (orderId: string, channelId: string | null, language: string): Promise<string | null> => {
    try {
      const [base, channel] = await Promise.all([
        createStorefrontAddressResolver(
          (id) => cradle().settingsReadPort.get('sales_channels.storefront_url', id, z.string()),
          cradle().storefrontBaseUrl,
        )(channelId),
        channelId
          ? lazyPort<SalesChannelResolutionPort>(ctx, 'salesChannelResolutionPort').getById(channelId)
          : null,
      ]);
      const path = `/orders/${encodeURIComponent(orderId)}`;
      return `${base.replace(/\/$/, '')}${storefrontPagePathFor({ path, channel, requestedLanguage: language })}`;
    } catch (error) {
      // The e-mail goes out without the link rather than not at all.
      ctx.log.warn({ err: error, orderId }, 'the address of the order page could not be read');
      return null;
    }
  };

  const confirmationRenderers = (): OrderConfirmationRenderers => ({
    payment: effectiveState.isPresent('payments')
      ? lazyPort<PaymentEmailRendererPort>(ctx, 'paymentEmailRendererPort')
      : noGatewayPaymentLineRenderer,
    shipping: effectiveState.isPresent('shipments')
      ? lazyPort<ShippingEmailRendererPort>(ctx, 'shippingEmailRendererPort')
      : noCarrierShippingLineRenderer,
  });

  /**
   * The per-order claim on a GA4 `purchase` conversion (issue #277).
   *
   * Registered on its own so the module has one instance of it, and built
   * over the EntityManager factory rather than over Redis: the claim is a
   * column on the order, which is what makes it survive a restart and never
   * expire. Nothing opens a claim here — `placeOrder` sets the column inside
   * the placement transaction, which is where an order first exists.
   */
  ctx.di.register({
    orderPurchaseConversion: ctx
      .asFunction(({ emFactory }: OrdersCradle) => new PurchaseConversionService(emFactory))
      .singleton(),
  });

  /**
   * Issue #3642 — what the buyer chose at checkout, kept after a refused placement so that
   * "Try again" reopens checkout as they left it: one draft per buyer session, in Redis, with a
   * one-hour TTL. Per-session state like `quick_order`'s preview, not a Command.
   */
  ctx.di.register({
    checkoutDraftStore: ctx
      .asFunction(({ redis }: OrdersCradle) => new CheckoutDraftStore(redis))
      .singleton(),
  });

  /**
   * The follow-ups an order transition owes
   * (`specs/142-order-transition-atomicity/`, D1–D3, D6).
   *
   * Registered here rather than built in the plugin body beside the transition
   * engine, because three things reach it and only one of them has a server:
   * the engine (routes), the sweep worker, and the repair command — which
   * composes the platform and never registers a route, so anything constructed
   * in the plugin body does not exist for it.
   *
   * Both owners are switchable and this module is not, and both edges are
   * declared in the manifest (`inventory` degrades, `credit_limits` refuses
   * placement). The handlers ask `effectiveState.isPresent(<owner>)` **before**
   * the gated port is touched and answer "waiting" as a value: a follow-up
   * runs after its status has committed, where a `ModuleDisabledError` would
   * reach nobody who could act on it. The two ports are resolved lazily like
   * every other one — this registration is a singleton and a gate may not be
   * frozen inside one.
   */
  /**
   * Issue #3841 — the two settings that decide when a sent order's pieces leave the stock, read
   * platform-wide per use and degrading to the manifest defaults, as every other read of this
   * module's settings does.
   */
  ctx.di.register({
    orderStockSettings: ctx
      .asFunction(() =>
        createOrderStockSettings((code, kind) =>
          readSetting(code, null, kind === 'boolean' ? z.boolean() : z.string(), undefined),
        ),
      )
      .singleton(),
  });

  ctx.di.register({
    orderTransitionEffectService: ctx
      .asFunction(({ emFactory, orderStockSettings }: OrdersCradle) => {
        const isPresent = (moduleId: string): boolean => effectiveState.isPresent(moduleId);
        const creditLimit = lazyPort<CreditLimitPort>(ctx, 'creditLimitService');
        const reservationApply = lazyPort<InventoryReservationApplyPort>(
          ctx,
          'inventoryReservationApplyPort',
        );
        return new OrderTransitionEffectService({
          emFactory,
          isPresent,
          log: ctx.log,
          handlers: createOrderTransitionEffectHandlers({
            isPresent,
            creditLimit: () => creditLimit,
            settleStock: (orderId, kind) =>
              settleOrderStock(
                { emFactory, reservationApply, consumeOnSent: () => orderStockSettings.consumeOnSent() },
                orderId,
                kind,
              ),
          }),
        });
      })
      .singleton(),
  });

  /**
   * The operator's repair of orders an earlier version left holding stock or
   * credit (`specs/142-order-transition-atomicity/`, D9), read off the cradle
   * by the `transition-effects-repair` command.
   *
   * It asks the two owners what orders still hold through their **read** ports
   * — `inventoryStockReadPort`, already an edge of this module, and
   * `creditLimitReadPort`, declared `degrades-without` for this one use. Each
   * is behind an accessor the service calls only after
   * `effectiveState.isPresent(<owner>)` answered yes: with an owner off, its
   * holdings are reported as not examined, which is the degrade the manifest
   * declares.
   */
  ctx.di.register({
    orderTransitionEffectRepairService: ctx
      .asFunction(({ emFactory, commandBus, orderTransitionEffectService }: OrdersCradle) => {
        const stockRead = lazyPort<InventoryStockReadPort>(ctx, 'inventoryStockReadPort');
        const creditRead = lazyPort<CreditLimitReadPort>(ctx, 'creditLimitReadPort');
        return new OrderTransitionEffectRepairService({
          emFactory,
          commandBus,
          effects: orderTransitionEffectService,
          isPresent: (moduleId) => effectiveState.isPresent(moduleId),
          stockRead: () => stockRead,
          creditRead: () => creditRead,
        });
      })
      .singleton(),
  });

  /**
   * Issue #3898 — the stored preview of settling the stock of orders sent before their pieces were
   * taken off, read off the cradle by the `stock-settlement` command. `inventory` classifies, through
   * `inventoryReservationApplyPort`, already an edge of this module; the service asks
   * `effectiveState.isPresent('inventory')` before the accessor resolves it, and refuses while it is
   * off.
   */
  ctx.di.register({
    orderStockSettlementPreviewService: ctx
      .asFunction(({ emFactory, commandBus, auditLogService, orderStockSettings }: OrdersCradle) => {
        const reservationApply = lazyPort<InventoryReservationApplyPort>(ctx, 'inventoryReservationApplyPort');
        return new OrderStockSettlementPreviewService({
          emFactory,
          commandBus,
          history: auditLogService,
          stockSettings: orderStockSettings,
          isPresent: (moduleId) => effectiveState.isPresent(moduleId),
          reservationApply: () => reservationApply,
        });
      })
      .singleton(),
    // Issue #3898, part 2 — applying that preview, by the command's `--apply` and the
    // `orders.stock_settlement` worker; gated on `inventory` the same way.
    orderStockSettlementApplyService: ctx
      .asFunction(({ emFactory, commandBus, auditLogService, orderStockSettings }: OrdersCradle) => {
        const reservationApply = lazyPort<InventoryReservationApplyPort>(ctx, 'inventoryReservationApplyPort');
        return new OrderStockSettlementApplyService({
          emFactory,
          commandBus,
          history: auditLogService,
          stockSettings: orderStockSettings,
          isPresent: (moduleId) => effectiveState.isPresent(moduleId),
          reservationApply: () => reservationApply,
        });
      })
      .singleton(),
    // Issue #3898, part 3 — the screen's reads, naming products through `catalog`'s port and
    // warehouses through `inventory`'s; and the producer its starts queue their work on.
    orderStockSettlementReadService: ctx
      .asFunction(({ emFactory }: OrdersCradle) => {
        const settlementCatalog = lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort');
        const settlementWarehouses = lazyPort<InventoryStockReadPort>(ctx, 'inventoryStockReadPort');
        return new OrderStockSettlementReadService({
          emFactory,
          productNames: async (productIds) => {
            if (productIds.length === 0) return new Map();
            const found = await settlementCatalog.findByIds(productIds);
            return new Map(found.map((product) => [product.id.toLowerCase(), { name: product.name, sku: product.sku }]));
          },
          warehouseNames: async () =>
            new Map((await settlementWarehouses.listWarehouses()).map((warehouse) => [warehouse.id.toLowerCase(), warehouse.name])),
        });
      })
      .singleton(),
    orderStockSettlementQueue: ctx
      .asFunction(({ moduleQueueRedis }: OrdersCradle) => new StockSettlementQueueProducer(moduleQueueRedis))
      .singleton(),
  });

  /**
   * Feature 026 US6 — admin orders visibility scope, defaulted here
   * (`specs/117-instance-bring-up/` Phase 6, FR-033). Sales-rep admins see only
   * orders from organizations they own; every other admin sees everything.
   *
   * It was contributed by `backend/src/composition.ts` and by
   * `backend/test/helpers/test-server.ts` and by nothing else, so a composition
   * that is neither — which is every client instance — could not resolve it.
   * The admin orders list is one of the first screens an operator opens, so the
   * absence was a 500 at the front of the admin surface after a boot that
   * looked fine.
   *
   * **The production root wrote the role lookup as `knex.raw`**, joining
   * `admin_users` to `admin_roles` on this module's `EntityManager` — two
   * modules' tables read outside either owner's gate, which no port check can
   * see because SQL names no specifier. The two ports say the same thing, and
   * `quote_requests`' `rfqAdminContextResolver` has read the role that way
   * since T132, so the port shape is the one with the prior art.
   *
   * The two owners join this manifest's binding `dependencies`, which costs
   * nobody an activation control: both declare `activation.nonDeactivatable`,
   * so neither has an absent state for a `degrades-without` entry to describe.
   * `organizations` was already there.
   *
   * `composeApp` does **not** default it and must not: the body reads a module's
   * table through a module's port and decides on a module's business rule
   * (`admin_roles.code === 'sales_representative'`), which is what kept it out
   * of T118b's actor-shaped nine. Its home is here.
   */
  ctx.di.register({
    ordersAdminScopeResolver: ctx
      .asFunction(() => {
        const admins = lazyPort<AdminUserReadPort>(ctx, 'adminUserReadPort');
        const roles = lazyPort<AdminRolePort>(ctx, 'adminRolePort');
        return async (request: FastifyRequest): Promise<{ allowAll: boolean }> => {
          const actor = request.actor as Actor | undefined;
          // Not a refusal: a non-admin caller is every storefront request, and
          // the admin routes this scopes are gated by `requireAdmin` already.
          // "No scope to apply" is the honest answer and the one the root gave.
          if (actor?.kind !== 'admin' || !actor.adminUserId) return { allowAll: true };
          const adminUser = await admins.findById(actor.adminUserId);
          // `getById` cannot 404 here: `admin_users_admin_role_fk` is
          // `on delete restrict`, so a non-null `adminRoleId` names a row.
          const role = adminUser?.adminRoleId ? await roles.getById(adminUser.adminRoleId) : null;
          if (role?.code !== 'sales_representative') return { allowAll: true };
          // Issue #305 — what the representative reaches is the ambient
          // tenant context's, which `organizations` derives by the one reach
          // rule; this only says that the list is scoped.
          return { allowAll: false };
        };
      })
      .singleton(),
  });

  // Issues #2904, #3757 — both `degrades-without`: with either off, the figures
  // leave out what only it knows.
  /**
   * Issue #3938 — the notes of anonymized customers. The grant is the kernel's, closed over here and never
   * registered in the container: the bus runs the erasure only with it. The module cannot be switched off, so
   * its own clock is enough and it registers no `ctx.erasurePass`.
   */
  const noteErasure = ctx.erasureGrant(PUT_AWAY_CUSTOMER_NOTE_ACTION);
  ctx.di.register({
    keptCustomerNoteService: ctx
      .asFunction(
        ({ emFactory }: OrdersCradle) =>
          new KeptCustomerNoteService({
            emFactory,
            commandBus: () => cradle().commandBus,
            accounts: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            retention: lazyPort<KeptDataRetentionPort>(ctx, 'keptDataRetentionPort'),
            erasure: noteErasure,
          }),
      )
      .singleton(),
  });
  const keptCustomerNotes = (): KeptCustomerNoteService => cradle().keptCustomerNoteService;
  ctx.subscribe(CUSTOMER_ACCOUNT_ANONYMIZED_EVENT, async (payload) => {
    const { customerAccountId } = payload as CustomerAccountAnonymizedEventV1;
    await withSystemScope(KEPT_CUSTOMER_NOTE_SCOPE_REASON, () => keptCustomerNotes().putAwayForAccount(customerAccountId));
  });
  const refundMarkFacts: OrderRefundMarkFacts = {
    payments: () => (effectiveState.isPresent('payments') ? lazyPort<PaymentReadPort>(ctx, 'paymentReadPort') : null),
    returns: () =>
      effectiveState.isPresent('returns') ? lazyPort<ReturnRefundReadPort>(ctx, 'returnRefundReadPort') : null,
  };

  ctx.di.register({
    orders: ctx
      .asFunction(
        ({
          emFactory,
          eventBus,
          commandBus,
          auditLogService,
          redis,
          orderPurchaseConversion,
          orderTransitionEffectService,
          orderStockSettings,
        }: OrdersCradle) =>
          commerceModule({
            emFactory,
            eventBus,
            commandBus,
            auditLogService,
            redis,
            purchaseConversion: orderPurchaseConversion,
            transitionEffects: orderTransitionEffectService,
            stockSettings: orderStockSettings,
            inventoryPresent: () => effectiveState.isPresent('inventory'),
            refundMarkFacts,
            keptCustomerNotes: keptCustomerNotes(),
            channelTimeZone: (salesChannelId) =>
              salesChannelTimeZoneFor((id) => cradle().settingsReadPort.get(SALES_CHANNEL_TIME_ZONE_SETTING, id, z.string()), salesChannelId),
            log: ctx.log,
            translate: (key, language, params, options) =>
              lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(
                'orders',
                key,
                language,
                params,
                options,
              ),
            // Issue #2457 — the order e-mail's totals and address labels are
            // the `core` bundle's.
            translateCore: (key, language, params, options) =>
              lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translate(
                'core',
                key,
                language,
                params,
                options,
              ),
            // Issue #3670 — under the first lines of a long order: how many more there are, and the
            // order's page in its own shop.
            translatePlural: (key, count, language, params, options) =>
              lazyPort<AdminI18nTranslatePort>(ctx, 'adminI18nService').translatePlural(
                'orders',
                key,
                count,
                language,
                params,
                options,
              ),
            orderPageUrl,
            // Ports, every one of them read lazily: this registration is a
            // singleton and a gate may not be frozen inside one.
            cartWritePort: lazyPort<CartWritePort>(ctx, 'cartWritePort'),
            // The two other `carts` names, and the three differ only in which
            // transaction they run in (feature 080, T048): `cartWritePort`
            // opens its own, `cartReadPort` reads on `carts`' own
            // `EntityManager`, and `cartPlacementApplyPort` takes placement's
            // because `carts_completed_order_fk` holds the completion and the
            // order together. Neither is an accessor: `carts` is
            // non-deactivatable, so it has no absent state to answer for.
            cartPlacementApply: lazyPort<CartPlacementApplyPort>(ctx, 'cartPlacementApplyPort'),
            cartRead: lazyPort<CartReadPort>(ctx, 'cartReadPort'),
            catalogProductRead: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
            catalogUrlKeys: lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
            catalogProductAvailability: lazyPort<CatalogProductAvailabilityPort>(
              ctx,
              'catalogProductAvailabilityPort',
            ),
            customerAccountRead: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
            // `specs/170-organization-roles/` FR-049 — the buyer's order read
            // scope asks whether the buyer holds `orders.view_organization`.
            // `organizations` is non-deactivatable and a binding dependency,
            // so this is the port itself, resolved per call.
            organizationPermissions: lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
            organizationDetails: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            // The Organization's method allow-lists, which placement and the
            // total preview refuse against. `organizations` is a binding
            // dependency, so this is the port itself and not a presence
            // accessor: an absent owner refuses at the call.
            organizationRestriction: lazyPort<OrganizationRestrictionPort>(
              ctx,
              'organizationRestrictionPort',
            ),
            // `specs/182-related-payers/` — read only for an order naming a payer;
            // `refuses-without` in the manifest (503 while the owner is off).
            relatedPayerPolicy: lazyPort<RelatedPayerPolicyPort>(ctx, 'relatedPayerPolicyPort'),
            deliveryMethodRead: () =>
              effectiveState.isPresent('delivery_methods')
                ? lazyPort<DeliveryMethodReadPort>(ctx, 'deliveryMethodReadPort')
                : null,
            paymentMethodRead: () =>
              effectiveState.isPresent('payment_methods')
                ? lazyPort<PaymentMethodReadPort>(ctx, 'paymentMethodReadPort')
                : null,
            invoiceRead: () =>
              effectiveState.isPresent('invoices')
                ? lazyPort<InvoiceReadPort>(ctx, 'invoiceReadPort')
                : null,
            invoicePdf: () =>
              effectiveState.isPresent('invoices')
                ? lazyPort<InvoicePdfPort>(ctx, 'invoicePdfPort')
                : null,
            orderTransferDetails: () =>
              effectiveState.isPresent('invoices')
                ? lazyPort<OrderTransferDetailsPort>(ctx, 'orderTransferDetailsPort')
                : null,
            withdrawalFunction: () =>
              effectiveState.isPresent('returns')
                ? lazyPort<WithdrawalFunctionReadPort>(ctx, 'withdrawalFunctionReadPort')
                : null,
            // The request a basket was seeded from, read back at placement
            // (`specs/143-crm-sales-opportunities/`, FR-100). Presence is asked
            // for the reason the `invoices` reads above ask it, and the
            // consequence is this module's `degrades-without` sentence for
            // `quoteRequestReadPort`: with the quote desk off an order is
            // placed exactly as before and names no request.
            quoteRequestRead: () =>
              effectiveState.isPresent('quote_requests')
                ? lazyPort<QuoteRequestReadPort>(ctx, 'quoteRequestReadPort')
                : null,
            // Feature 162 — the custom-field values a vouched Quote Request
            // carries into the Order (`custom_fields` is not deactivatable).
            customFieldCarry: () => lazyPort<CustomFieldCarryPort>(ctx, 'customFieldCarryPort'),
            // The payment row placement opens (feature 080, T048; D-179). **No
            // presence question**, unlike every other switchable owner on this
            // list — and the difference is a fallback rather than a lock. An
            // order without a record of what is owed is not an order, so there
            // is nothing to degrade to and the gate on `payments`' own
            // registration refuses the placement: the `refuses-without` entry in
            // this module's manifest, whose sentence says how much wider the
            // real consequence is. Resolved lazily like every other port,
            // because this factory body runs once and a gate may not be frozen
            // inside a singleton.
            paymentPlacementApply: lazyPort<PaymentPlacementApplyPort>(
              ctx,
              'paymentPlacementApplyPort',
            ),
            // Feature 075, Phase C (issue #195) — `addressServicePort`, the
            // record-mapping adapter, rather than the `addressService` class
            // registration beside it. The class hands back `addresses`' entity
            // and `Address` is structurally assignable to `AddressRecord`, so
            // the old name compiled while the entity crossed the boundary.
            addressService: lazyPort<AddressServicePort>(ctx, 'addressServicePort'),
            addressRead: lazyPort<AddressReadPort>(ctx, 'addressReadPort'),
            customFieldValues: lazyPort<OrdersCradle['customFieldValueService']>(
              ctx,
              'customFieldValueService',
            ),
            // Feature 157 — the admin list's custom-field filters.
            customFieldListFilter: lazyPort<CustomFieldListFilterPort>(ctx, 'customFieldListFilterPort'),
            creditLimit: lazyPort<CreditLimitPort>(ctx, 'creditLimitService'),
            creditAvailability: lazyPort<CreditAvailabilityReadPort>(ctx, 'creditAvailabilityReadPort'),
            pricingService: lazyPort<OrdersCradle['pricingService']>(ctx, 'pricingService'),
            displayModes: lazyPort<ProductDisplayModePort>(ctx, 'productDisplayModePort'),
            promotionService: lazyPort<OrdersCradle['promotionService']>(ctx, 'promotionService'),
            promotionUsageFinalizer: lazyPort<PromotionUsageFinalizer>(
              ctx,
              'promotionUsageFinalizer',
            ),
            inventory: inventoryPorts,
            salesChannelMembership: lazyPort<OrdersCradle['salesChannelMembershipPort']>(
              ctx,
              'salesChannelMembershipPort',
            ),
            // Spec 202 (T081) — `product_visibility_rules` is `degrades-without`: presence is
            // decided here, in front of the port; absent, no order line is checked.
            productVisibility: createOrderLineVisibility({
              isPresent: () => effectiveState.isPresent('product_visibility_rules'),
              port: () => lazyPort<AdminProductVisibilityPort>(ctx, 'adminProductVisibilityPort'),
            }),
            // Accessors, not values: read where the service uses them rather
            // than here, where this factory body runs once (feature 074) — and
            // each behind the presence probe its `degrades-without` declaration
            // already promises (D-228).
            //
            // The probe is not the same question the eight `lazyPort` accessors
            // above ask of theirs. These three names are plain
            // `ctx.di.register` registrations, so an owner the composition
            // never installed is not a gated 503 but an `AwilixResolutionError`
            // at the first read — which is what killed the first scaffolded
            // instance to reach route registration, `payment_methods` and
            // `delivery_methods` being outside the default module set.
            // `isPresent` collapses never-installed and switched-off into
            // `false`, so one probe answers both axes and `order-service.ts`
            // takes its no-adapter path either way.
            //
            // They stay plain container reads rather than becoming gated ports:
            // five modules push into `paymentAdapterRegistry` and two into
            // `shippingAdapterRegistry` from a **boot hook**, which for a gated
            // port is `gated-port-before-first-request` — converting the
            // registration would turn one defect into seven (D-228).
            paymentAdapterRegistry: () =>
              effectiveState.isPresent('payment_methods')
                ? cradle().paymentAdapterRegistry
                : null,
            shippingAdapterRegistry: () =>
              effectiveState.isPresent('delivery_methods')
                ? cradle().shippingAdapterRegistry
                : null,
            paymentOrderStatusRegistry: () =>
              effectiveState.isPresent('payment_methods')
                ? cradle().paymentOrderStatusRegistry
                : null,
            mailer: lazyPort<OrdersCradle['emailMailer']>(ctx, 'emailMailer'),
            confirmationRenderers,
            getTransactionalEmailSender: () => cradle().transactionalEmailSenderAccessor(),
            getRfqService: () => lazyPort<OrdersCradle['rfqService']>(ctx, 'rfqService'),
            requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
            requireCustomer: (req, reply) => cradle().requireCustomer(req, reply),
            requireBoundApiKey: (...args: Parameters<OrdersCradle['requireBoundApiKey']>) =>
              cradle().requireBoundApiKey(...args),
            resolveCustomerContext: (req: FastifyRequest) => cradle().customerContextResolver(req),
            resolveAdminOrdersScope: (req: FastifyRequest) =>
              cradle().ordersAdminScopeResolver(req),

            // The tenancy reads, composed from the same two halves every other
            // consumer uses since T138 — and, as there, with no `catch` around
            // a port call, which would read a disabled-module throw as "no
            // restriction" on a path whose job is to restrict.
            assertOrganizationCanTransact: async (organizationId: string): Promise<void> => {
              await cradle().organizationReadPort.assertCanTransact(organizationId);
            },
            resolveOrganizationPaymentMethodAllowList: (req: FastifyRequest) =>
              resolveAllowList(req, 'paymentMethodIds'),
            resolveOrganizationDeliveryMethodAllowList: (req: FastifyRequest) =>
              resolveAllowList(req, 'deliveryMethodIds'),

            // The nine settings reads. Seven of them were passed by production
            // and by no test at all — see the note at the top of this file.
            resolveOrderBusinessIdPrefix: (channelId) =>
              readSetting('orders.business_id.prefix', channelId, z.string(), ''),
            resolveOrderBusinessIdSuffix: (channelId) =>
              readSetting('orders.business_id.suffix', channelId, z.string(), ''),
            resolveReorderEnabled: (channelId) =>
              readSetting('orders.reorder_enabled', channelId, z.boolean(), true),
            resolveOrderConfirmationRecipients: (channelId) =>
              readSetting(
                'orders.confirmation_recipients',
                channelId,
                z.array(z.string()),
                [] as string[],
              ),
            resolveMinOrderValue: (channelId) =>
              readSetting('orders.min_order_value', channelId, z.number(), 0),
            resolveChannelFulfilmentStrategy: (channelId) =>
              readSetting(
                'inventory.fulfilment_strategy',
                channelId,
                z.enum([
                  'any',
                  'default_first',
                  'lowest_stock_first',
                  'highest_stock_first',
                  'defined_order',
                ]),
                'default_first' as const,
              ),
            resolveChannelFulfilmentWarehouseOrder: (channelId) =>
              readSetting(
                'inventory.fulfilment_strategy_warehouse_order',
                channelId,
                z.array(z.string()),
                [] as string[],
              ),
            resolveChannelAllowNegativeStock: (channelId) =>
              readSetting('inventory.allow_negative_stock', channelId, z.boolean(), false),
            // Real per-product VAT from the tax rules. No `catch` (issue #84):
            // `taxRateFor` answers "no rule and no default" as `{ source:
            // 'none' }`, so the only errors it raises are a failing database and
            // `taxes` being switched off — and a flat 23% invented for either is
            // a tax figure on a real order, printed on a real invoice, that no
            // rule in the deployment supports.
            resolveTaxRate: (input) => createProductTypeRateReader(cradle().taxService)(input),

            exposeOrderService: (service) => {
              exposed.orderService = service;
            },
            exposeOrderListService: (service) => {
              exposed.orderListService = service;
            },
            exposeOrderTransitionService: (service) => {
              exposed.orderTransitionService = service;
            },
            exposeOrderStatusGraphService: (service) => {
              exposed.orderStatusGraphService = service;
            },
            exposeOrderCommentService: (service) => {
              exposed.orderCommentService = service;
            },
          }),
      )
      .singleton(),
  });

  /** Anonymous callers and customers with no organisation are unrestricted. */
  const resolveAllowList = async (
    request: FastifyRequest,
    kind: 'paymentMethodIds' | 'deliveryMethodIds',
  ): Promise<string[] | null> => {
    const organizationId = cradle().customerOrganizationIdResolver(request);
    if (organizationId === null) return null;
    return cradle().organizationRestrictionPort.allowedIdsFor(organizationId, kind);
  };

  // The three accessors. Each answers `null` until the plugin registers, which
  // is the same contract the root-held getters had — the difference is that the
  // binding belongs to this module rather than to whichever root remembered a
  // sink.
  ctx.di.providePort(
    'orderServiceAccessor',
    ctx.asFunction((): (() => OrderService | null) => () => exposed.orderService).singleton(),
  );
  ctx.di.providePort(
    'orderListServiceAccessor',
    ctx
      .asFunction((): (() => OrderListService | null) => () => exposed.orderListService)
      .singleton(),
  );
  ctx.di.providePort(
    'orderTransitionServiceAccessor',
    ctx
      .asFunction((): (() => OrderTransitionService | null) => () => exposed.orderTransitionService)
      .singleton(),
  );

  /** The transition service the assistant's status-change tools call at confirm time. */
  const transitionService = (): OrderTransitionService | null =>
    cradle().orderTransitionServiceAccessor();

  // ---------------------------------------------------------------------------
  // Feature 075, Phase P — the published surface.
  //
  // The three accessors above hand out a *class*, and eleven modules type their
  // holder with it. The four ports below are what they rewire to: the same
  // behaviour, expressed in shapes that carry no `Order` entity and no
  // `EventBus`. The accessors stay for the consumers Phase C has not reached.
  //
  // `orderPlacementPort` and `orderListPort` keep the accessors' timing —
  // both services are constructed inside the plugin body, so a call made
  // before route registration legitimately has nothing to call. They answer
  // that with a 503 rather than a `null` a caller has to remember to check;
  // a `null` accessor is indistinguishable from a wiring mistake, and
  // `quick_order` already translates it into a 503 by hand.
  // ---------------------------------------------------------------------------

  /**
   * Feature 162 — a Sales Opportunity's custom-field values received into an
   * Order created from it (`specs/162-custom-fields-value-carry/`, contract
   * `carry-api.md` §4.2). The carry is planned by `custom_fields`.
   */
  ctx.di.providePort<CustomFieldCarryReceiverPort>(
    'orderCustomFieldCarryPort',
    ctx
      .asFunction(
        ({ commandBus }: OrdersCradle) =>
          new OrderCustomFieldCarryReceiver({
            commandBus,
            customFieldCarry: lazyPort<CustomFieldCarryPort>(ctx, 'customFieldCarryPort'),
          }),
      )
      .singleton(),
  );

  // Issue #3757 — what settled returns left to pay for an order; asked by `payments` and `returns`.
  ctx.di.providePort<OrderAmountDueReadPort>(
    'orderAmountDueReadPort',
    ctx
      .asFunction(({ emFactory }: OrdersCradle) => new OrderAmountDueService({ emFactory, facts: refundMarkFacts }))
      .singleton(),
  );

  // `specs/182-related-payers/` (FR-070) — the orders a related payer pays for, read under
  // a system scope by `payer_organization_id`; consumed by `related_payers` only.
  ctx.di.providePort<PaidOrderReadPort>(
    'paidOrderReadPort',
    ctx
      .asFunction(
        ({ emFactory }: OrdersCradle) =>
          new PaidOrderReadService({
            emFactory,
            organizations: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
            amountDue: new OrderAmountDueService({ emFactory, facts: refundMarkFacts }),
            invoiceRead: () =>
              effectiveState.isPresent('invoices') ? lazyPort<InvoiceReadPort>(ctx, 'invoiceReadPort') : null,
            lineLinks: {
              availability: lazyPort<CatalogProductAvailabilityPort>(ctx, 'catalogProductAvailabilityPort'),
              urlKeys: lazyPort<CatalogProductUrlKeyReadPort>(ctx, 'catalogProductUrlKeyReadPort'),
            },
            variants: lazyPort<CatalogProductReadPort>(ctx, 'catalogProductReadPort'),
          }),
      )
      .singleton(),
  );

  ctx.di.providePort<OrderEmailLanguagePort>(
    'orderEmailLanguagePort',
    ctx
      .asFunction(({ emFactory }: OrdersCradle) => ({
        languageOf: async (order: OrderRecord) =>
          orderEmailLanguage(
            emFactory(),
            order,
            order.language
              ? null
              : (await lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort').findById(order.placedByCustomerAccountId))
                  ?.preferredLanguage,
          ),
      }))
      .singleton(),
  );

  ctx.di.providePort<OrderReadPort>(
    'orderReadPort',
    ctx
      .asFunction(
        ({ emFactory, orderStockSettings }: OrdersCradle) =>
          new OrderReadService(
            emFactory,
            lazyPort<OrganizationPermissionPort>(ctx, 'organizationPermissionPort'),
            // `isTerminal` (186 US4) reads the graph the routes write.
            () => requireExposed(exposed.orderStatusGraphService, 'the order status graph'),
            // `specs/187-side-table-extensions/` FR-058 — `include` on the
            // record reads; resolved only for a read that names one.
            lazyEntityExtensionReads(() => ctx.cradle<{ entityExtensionReads: EntityExtensionReads }>().entityExtensionReads),
            // Issue #3841 — the sent lines follow `orders.stock.sent_status`.
            () => orderStockSettings.sentStatusCodes(),
          ),
      )
      .singleton(),
  );

  ctx.di.providePort<OrderListPort>(
    'orderListPort',
    ctx
      .asFunction((): OrderListPort => ({
        // The port's scope names an explicit set (a caller that has already
        // established its reach narrows to it); the list states it the way it
        // states every reach, through the platform's helpers (issue #305).
        list: (query, scope) =>
          requireExposed(exposed.orderListService, 'order list').list(
            query,
            scope ? orderListScopeFor({ kind: 'allowed', organizationIds: scope.allowedOrganizationIds }) : undefined,
          ),
      }))
      .singleton(),
  );

  /**
   * Deprecated since 0.114.0 (`specs/186-aggregate-ports/` US11): its one
   * method delegates to `orderCommandPort.place`, so a caller of either runs
   * the same `order.place` Command, request parsing and record mapping — the
   * deprecated call simply passes no `source` and no `extensions`. Kept until
   * its last caller, `quick_order`'s one-click buy, has moved; removable whole
   * from 0.115.0.
   */
  ctx.di.providePort<OrderPlacementPort>(
    'orderPlacementPort',
    ctx
      .asFunction((): OrderPlacementPort => {
        const commands = lazyPort<OrderCommandPort>(ctx, 'orderCommandPort');
        return {
          placeOrder: (customerContext, req, options) =>
            commands.place(customerContext, req, {
              ...(options?.language ? { language: options.language } : {}),
              // Issue #1308 — the request's scope language the basket is judged in.
              ...(options?.languageTag ? { languageTag: options.languageTag } : {}),
              ...(options?.workingBasketId ? { workingBasketId: options.workingBasketId } : {}),
            }),
        };
      })
      .singleton(),
  );

  /**
   * Feature 155 (FR-039) — the checkout preview's quote-source confirmation, for
   * `carts`' submit-for-approval. Same timing as `orderPlacementPort`: the
   * service is built inside the plugin body, so a call before route
   * registration answers 503 rather than a guess.
   */
  ctx.di.providePort<OrderQuoteSourcePort>(
    'orderQuoteSourcePort',
    ctx
      .asFunction((): OrderQuoteSourcePort => ({
        quoteSourceHonoursExemptions: (input) =>
          requireExposed(exposed.orderService, 'quote-source confirmation').quoteSourceHonoursExemptions(input),
        lockForSupersession: (input) =>
          requireExposed(exposed.orderService, 'quote supersession lock').lockForSupersession(input),
      }))
      .singleton(),
  );

  /**
   * The templated status-change announcement (feature 038 FR-007).
   *
   * `payments` and `shipments` move an order's status inside their own
   * transaction and then announce it, which they do today by importing this
   * module's event builder and handing it their own `EventBus`. The four event
   * names are not known at compile time — the status set is
   * admin-configurable — so the naming scheme has to live in exactly one
   * place, and that place is this module.
   */
  ctx.di.providePort<OrderStatusAnnouncePort>(
    'orderStatusAnnouncePort',
    ctx
      .asFunction(({ eventBus }: OrdersCradle): OrderStatusAnnouncePort => ({
        announceStatusChanged: (change) => {
          emitOrderStatusAfter(eventBus, change);
        },
      }))
      .singleton(),
  );

  /**
   * `specs/186-aggregate-ports/` US4 (issue #1823, D-293) — the Order
   * aggregate's write port: the lifecycle status, the money axis an operator
   * sets, custom-field values, comments and external references, each the
   * Command its admin route runs, and the placement the buyer checkout runs
   * (US11), with the ambient actor. The services are
   * built in the plugin body, so they are resolved per call, and a call
   * before route registration answers 503.
   */
  ctx.di.providePort<OrderCommandPort>(
    'orderCommandPort',
    ctx
      .asFunction(
        ({ emFactory, commandBus }: OrdersCradle) =>
          new OrderCommandService({
            emFactory,
            commandBus,
            transitions: () => requireExposed(exposed.orderTransitionService, 'order transitions'),
            graph: () => requireExposed(exposed.orderStatusGraphService, 'the order status graph'),
            orders: () => requireExposed(exposed.orderService, 'order payment status and placement'),
            comments: () => requireExposed(exposed.orderCommentService, 'order comments'),
          }),
      )
      .singleton(),
  );

  /**
   * The money axis of an order, written on the **caller's** `EntityManager`
   * (feature 080, T048; D-169).
   *
   * `payments` held this module's `Order` class for it until T048: a gateway
   * callback moves the payment row and `orders.payment_status` in one
   * transaction, and `payments_order_fk` is what obliges it to. The seam is
   * unchanged — same transaction, same constraint, same column — and what moved
   * is the statement, to the module that owns the table. `OrderPaymentStatusApplyPort`
   * is declared in this module's `ports/` directory rather than in
   * `@endora-commerce/contracts`, because its first parameter is a MikroORM
   * `EntityManager` and FR-034 keeps that package free of them.
   *
   * The lifecycle half stays `orderCommandPort` above, called after the
   * settlement commits. Two ports rather than one because they run in two
   * different transactions, which is a fact about the seam and not a shape
   * anybody chose.
   */
  ctx.di.providePort<OrderPaymentStatusApplyPort>(
    'orderPaymentStatusApplyPort',
    ctx
      .asFunction(
        ({ orderTransitionEffectService }: OrdersCradle) =>
          new OrderPaymentStatusApplyService(orderTransitionEffectService),
      )
      .singleton(),
  );

  /** Issue #3757 — a return settled without a payout reads the payment status on its own transaction. */
  ctx.di.providePort<OrderPaymentStatusLockPort>(
    'orderPaymentStatusLockPort',
    ctx.asFunction(() => new OrderPaymentStatusLockService()).singleton(),
  );

  /**
   * Drains outstanding payment-status follow-ups after the settlement commits.
   * `orderPaymentStatusApplyPort` records the obligation on the caller's
   * transaction; `orders` owns the transition-effect service and credit-limit
   * access, so `payments` uses this port for the post-commit attempt.
   */
  ctx.di.providePort<OrderPaymentSettlementEffectsPort>(
    'orderPaymentSettlementEffectsPort',
    ctx
      .asFunction(
        ({ orderTransitionEffectService }: OrdersCradle) =>
          new OrderPaymentSettlementEffectsService(orderTransitionEffectService),
      )
      .singleton(),
  );

  /**
   * The order facts a return settlement needs (feature 046 R4), as this
   * module's port instead of a class both roots constructed (T143c).
   *
   * `OrderReturnContextProvider` reads `orders` tables and implements an
   * interface `returns` declares, so it was always this module's to build — but
   * a root's instance is ungated: it kept answering with `orders` switched off,
   * which is the Constitution XVII hole the restated SC-001 names. The bridge
   * `returns` receives forwards to this name per settlement, so the gate is
   * asked at the call rather than at composition.
   */
  ctx.di.providePort(
    'orderReturnContextPort',
    ctx
      .asFunction(
        ({ emFactory, auditLogService }: OrdersCradle) =>
          new OrderReturnContextProvider(
            emFactory,
            {
              graph: () => requireExposed(exposed.orderStatusGraphService, 'the order status graph'),
              history: auditLogService,
            },
            refundMarkFacts.payments,
          ),
      )
      .singleton(),
  );

  /**
   * Issue #1030 — the reads of what an integration records on an order about
   * the external system it hands the order to: that system's number, the
   * hand-over's state and its words on a refusal. The write is
   * `orderCommandPort.setExternalReference`; the reads are this module's own
   * org-scoped entity. Registered with `providePort`, so a caller resolving it
   * per use is refused while this module is absent.
   */
  ctx.di.providePort<OrderExternalReferencePort>(
    'orderExternalReferencePort',
    ctx
      .asFunction(
        ({ emFactory }: OrdersCradle) => new OrderExternalReferenceService({ emFactory }),
      )
      .singleton(),
  );

  ctx.routes(async (app) => {
    await cradle().orders(app);

    await registerKeptCustomerNoteRoutes(app, {
      emFactory: cradle().emFactory,
      notes: keptCustomerNotes,
      requireAdmin: cradle().requireAdmin,
    });
    await startKeptCustomerNotes({
      processRunsWorkers: cradle().processRunsWorkers,
      moduleQueueRedis: cradle().moduleQueueRedis,
      notes: keptCustomerNotes,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });
    // Issue #3898, part 3 — the stock settlement screen's routes. Resolved per request, so the
    // services and the queue are the container's at the moment of the call.
    const settlementPermissions = lazyPort<PermissionReadPort>(ctx, 'permissionService');
    await registerStockSettlementRoutes(app, {
      requireAdmin: deferRequireAdmin(() => cradle().requireAdmin),
      isPresent: (moduleId) => effectiveState.isPresent(moduleId),
      previews: () => cradle().orderStockSettlementPreviewService,
      applies: () => cradle().orderStockSettlementApplyService,
      reads: () => cradle().orderStockSettlementReadService,
      queue: () => cradle().orderStockSettlementQueue,
      permissionsOf: (adminUserId) => settlementPermissions.listPermissions(adminUserId),
    });
    app.addHook('onClose', async () => {
      const queue = cradle().orderStockSettlementQueue;
      if (queue instanceof StockSettlementQueueProducer) await queue.close();
    });

    await registerCheckoutDraftRoutes(app, {
      store: cradle().checkoutDraftStore,
      requireCustomer: (req, reply) => cradle().requireCustomer(req, reply),
      resolveCustomerContext: (req: FastifyRequest) => cradle().customerContextResolver(req),
    });

    // The sweep that retries outstanding order follow-ups
    // (`specs/142-order-transition-atomicity/`, D6). `ctx.worker` applies
    // `defineModuleWorker('orders', …)`, which is what puts the consumer in the
    // registry the platform reconciles and stops.
    //
    // Attached here rather than at registration for the reason every worker in
    // the tree is: this is where `app.log` exists, and a `BACKEND_ROLE=worker`
    // process reaches it — it builds the server to register module plugins and
    // never listens. Built only where the host says this process consumes
    // queues and offers a connection to build one on; the shared test server
    // says neither, and drives `sweep()` directly.
    await startTransitionEffectSweep({
      processRunsWorkers: cradle().processRunsWorkers,
      moduleQueueRedis: cradle().moduleQueueRedis,
      effects: cradle().orderTransitionEffectService,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
      onClose: (close) => {
        app.addHook('onClose', close);
      },
    });

    // Issue #3898 — the consumer that applies a stock settlement started from the screen; attached
    // here for the same reasons as the sweep above.
    startStockSettlementWorker({
      processRunsWorkers: cradle().processRunsWorkers,
      moduleQueueRedis: cradle().moduleQueueRedis,
      settlements: cradle().orderStockSettlementApplyService,
      previews: cradle().orderStockSettlementPreviewService,
      log: ctx.log,
      attach: (worker) => ctx.worker(worker, { logger: app.log }),
    });
  });

  /**
   * The default subject and content for the 4 transactional emails this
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
    defaults.register('order_confirmation', ORDER_CONFIRMATION_DEFAULT, 'orders');
    defaults.register('order_comment', ORDER_COMMENT_DEFAULT, 'orders');
    defaults.register('reorder_created', REORDER_CREATED_DEFAULT, 'orders');
    defaults.register('admin_created_order', ADMIN_CREATED_ORDER_DEFAULT, 'orders');
  });

  /**
   * The assistant tools this module contributes (D-44).
   *
   * The production root built these and the harness did not, so the order
   * resolver and the status-change mutations were exercised by no test at all.
   * Composing them here composes them in both, which closes that parity gap as
   * a side effect of the move.
   *
   * A push, not a pull: the registry is a plain registration, so this resolves
   * no gate, and the host drops every tool whose recorded owner is not
   * effectively present. `getTransitionService` stays a getter — it is read at
   * confirm time, long after boot, and answers `null` until the plugin binds —
   * and it is declared **outside** this hook: the port resolution inside it
   * would be a boot-site read of a gated port whichever function it sits in,
   * because `siteAt` is lexical, and this module's own gate is one that can
   * close.
   */
  /**
   * How many orders are attributed to a sales channel (feature 075, D-87).
   *
   * `sales_channels` used to count them itself, naming this module's table and
   * this module's column in raw SQL. A read port would have been the wrong
   * repair for the whole seam: `sales_channels` is `nonDeactivatable`, and the
   * lifecycle refuses to disable a module a non-deactivatable one depends on,
   * so the same edge onto `quote_requests` — switchable, and the other half of
   * that one statement — would have taken the operator's RFQ switch away in
   * order to count rows before a channel delete.
   *
   * A **contribution** hook: it pushes an inert counter into
   * `salesChannelAttributionRegistry`, an ungated registry, and carries no
   * presence probe (D-67/D-68). It contributes nothing else and does no work of
   * its own, so it stays separate from every hook that does.
   */
  ctx.onBoot(() => {
    registerOrderSalesChannelAttributions(
      lazyPort<SalesChannelAttributionRegistryPort>(ctx, 'salesChannelAttributionRegistry'),
      cradle().emFactory,
    );
  });

  /**
   * The Order record type for admin global search
   * (`specs/150-admin-global-search/`, T029) — a **contribution** hook: it
   * pushes an inert provider into `admin_search`'s ungated registry and does
   * nothing else, so it carries no presence probe (D-67/D-68) and stays
   * separate from every hook that does work. The registry drops the provider
   * at enumeration while this module or `admin_search` is absent.
   *
   * The scope is the order list's own: the request's tenant context is derived
   * by the same decision `ordersAdminScopeResolver` makes for the list (role
   * code `sales_representative` → the assigned organizations), and the
   * provider runs inside that request.
   */
  ctx.onBoot(() => {
    lazyPort<AdminSearchProviderRegistryPort>(ctx, 'adminSearchProviderRegistry').register(
      createOrderAdminSearchProvider({
        search: async (query) => {
          const service = cradle().orderListServiceAccessor();
          if (service === null) throw new Error('orders: the order list service is not composed yet');
          return service.searchForAdmin(query, orderListScopeFor(orgConstraintFor()));
        },
      }),
    );
  });

  /**
   * Issue #428 — the minimum order value is a typed money amount, so a write
   * with more than two decimal places is refused (`400 AMOUNT_PRECISION_EXCEEDED`).
   * A **contribution** hook, like the two above: it pushes an inert validator
   * into `settings`' registry, which filters by contributor presence at
   * enumeration, so it carries no presence probe (D-67/D-68).
   *
   * Issue #3841 — beside it, the save rule of `orders.stock.sent_status`:
   * `cancelled` is no sent status (`400 VALIDATION_FAILED`).
   */
  ctx.onBoot(() => {
    const validators = lazyPort<SettingWriteValidatorRegistryPort>(ctx, 'settingWriteValidatorRegistry');
    validators.register(createMinOrderValueValidator());
    validators.register(createSentStatusValidator());
  });

  /**
   * Issue #3898, part 3 — beside `orders.stock.consume_on_sent`, the notice that leads to the stock
   * settlement screen while orders sent before the 0.118.0 upgrade wait for one.
   */
  ctx.onBoot(() => {
    lazyPort<SettingNoticeRegistryPort>(ctx, 'settingNoticeRegistry').register(
      createStockSettlementNotice({
        isPresent: (moduleId) => effectiveState.isPresent(moduleId),
        seesEveryCustomer: () => orgConstraintFor().kind === 'all',
        sentBeforeUpgrade: async () => {
          const em = cradle().emFactory();
          const codes = [...(await cradle().orderStockSettings.sentStatusCodes())];
          if (codes.length === 0) return false;
          const upperBound = await settlementUpperBound(em, new Date());
          const [row] = await em.execute<Array<{ found: boolean }>>(
            `select exists(select 1 from "orders" where "placed_at" < ? and "status" in (select jsonb_array_elements_text(?::jsonb))) as "found"`,
            [upperBound, JSON.stringify(codes)],
          );
          return row?.found === true;
        },
        settled: async () => {
          const [row] = await cradle()
            .emFactory()
            .execute<Array<{ found: boolean }>>(`select exists(select 1 from "order_stock_settlements" where "status" = 'finished') as "found"`);
          return row?.found === true;
        },
      }),
    );
  });

  ctx.onBoot(() => {
    const registry = cradle().promptActionToolRegistry;
    for (const tool of ordersPromptTools({
      emFactory: cradle().emFactory,
      organizationDetails: lazyPort<OrganizationDetailsPort>(ctx, 'organizationDetailsPort'),
      customerAccountRead: lazyPort<CustomerAccountReadPort>(ctx, 'customerAccountReadPort'),
      getTransitionService: transitionService,
    })) {
      registry.register(tool);
    }
  });

  // `specs/192-organization-merge/` T058 — this module's part of an
  // Organization merge: its own rows naming the loser follow the survivor,
  // through its own Command (`order.merge_reassign`). Registration only; the
  // platform's runner calls it per merge, never while this module is off.
  ctx.merge.participate(
    'organization',
    ORDER_MERGE_PARTICIPATION_KEY,
    new OrderMergeParticipant({
      emFactory: () => cradle().emFactory(),
      commandBus: { run: (command) => cradle().commandBus.run(command) },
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
 *
 * **`Order` is a `@TransitivelyScoped` chain parent, which makes a second copy
 * of this array louder than D-160.6.1's silent-empty case and worse.**
 * `invoices`' `Invoice` names its tenant parent **by class name**, so two
 * `Order` classes in one process do not miss a lookup — they raise
 * `UnresolvableTenantParentError` at ORM init, inside `setupBackendServer`,
 * failing every file in the fork rather than the test that caused it. That is
 * why nothing outside this package may name an entity file of this module by
 * filesystem path in a process that also loads this artefact:
 * `backend/test/helpers/package-entities.ts` is the supported way in, and
 * `check:singleton-identity` is what measures it.
 */
export const entities = [
  OrderAppliedPromotion,
  OrderComment,
  OrderItem,
  OrderItemGroup,
  OrderKeptCustomerNote,
  OrderListSavedView,
  OrderOverpaymentReturn,
  OrderPlacementIntent,
  OrderStatusTransition,
  OrderTransitionEffect,
  OrderExternalReference,
  OrderStatus,
  OrderStockSettlement,
  OrderStockSettlementItem,
  OrderStockSettlementProduct,
  Order,
];
