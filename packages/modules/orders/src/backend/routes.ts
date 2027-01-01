import type { FastifyInstance, FastifyRequest } from 'fastify';
import { DEFAULT_ORDER_STOCK_SETTINGS, type OrderStockSettings } from './services/order-stock-settings.js';
import { stockOnCancelOf } from './services/order-stock-on-cancel.js';
import { shownPendingEffects } from './domain/pending-effects.js';

/** Issue #3841 — what an admin order read needs to know of the stock: the settings, and whether `inventory` is present. */
interface OrderStockView {
  readonly settings: OrderStockSettings;
  readonly inventoryPresent: () => boolean;
}
const DEFAULT_ORDER_STOCK_VIEW: OrderStockView = { settings: DEFAULT_ORDER_STOCK_SETTINGS, inventoryPresent: () => true };
import {
  lineAmountHalfUp,
  recordExtraPaymentReturnRequestSchema,
  recordOverpaymentReturnRequestSchema,
  adminAddOrderCommentRequestSchema,
  adminCreateOrderRequestSchema,
  adminOrderPaymentStatusTransitionSchema,
  adminOrderPreviewRequestSchema,
  adminOrdersListQuerySchema,
  adminOrderStatusTransitionSchema,
  bulkOrderStatusRequestSchema,
  bulkPrintInvoicesRequestSchema,
  createOrderSavedViewRequestSchema,
  createOrderStatusRequestSchema,
  customFieldValuesSchema,
  customerAddOrderCommentRequestSchema,
  ERROR_CODES,
  isCustomFieldFilterUnavailableFailure,
  isCustomFieldValidationFailure,
  organizationCompanyTaxId,
  organizationPermissionPreHandler,
  OrganizationCannotTransactError,
  orderPreviewTotalRequestSchema,
  placeOrderRouteRequestSchema,
  requestScopeLanguage,
  setOrderTransitionsRequestSchema,
  updateOrderSavedViewRequestSchema,
  updateOrderStatusRequestSchema,
  unitPriceHalfUp,
  withChannelOrderRules,
  isUuidShape,
  taxRatesByProductType,
} from '@endora-commerce/contracts';
import type {
  AdminOrderDetail,
  Order as OrderResponse,
  OrderPendingEffect,
  CatalogProductAvailabilityPort,
  CatalogProductReadPort,
  CatalogProductUrlKeyReadPort,
  CustomerAccountReadPort,
  CustomFieldListFilterPort,
  CustomFieldValuePort,
  DeliveryMethodReadPort,
  InvoicePdfPort,
  InvoiceReadPort,
  LinePricePort,
  LinePricesPort,
  OrganizationDetailsPort,
  OrganizationPermissionPort,
  PaymentMethodReadPort,
} from '@endora-commerce/contracts';
import type { EntityManager } from '@mikro-orm/postgresql';
import { HttpError, productAudienceOf } from '@endora-commerce/platform/http';
import { orgInScope } from '@endora-commerce/platform/tenancy';
import { getResolvedChannel, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { SalesChannelMembershipPort } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { orderSummaryNumbers, orderTotalsMoney } from './services/order-money.js';
import { assertDeliveryCurrency, assertLineCurrencies, assertPaymentSurchargeCurrency, type OrderService } from './services/order-service.js';
import { assertMethodsOfferedInChannel } from './services/method-channel-gate.js';
import {
  customerAudience,
  previewBelowMinimums,
  previewLineAvailability,
} from './services/preview-line-availability.js';
import { assertWithinAdminOrderItemBound } from './services/request-minimums.js';
import type { OrderStatusGraphService } from './services/order-status-graph-service.js';
import type { OrderTransitionService } from './services/order-transition-service.js';
import { orderListScopeFor, type OrderListService, type OrderListScope } from './services/order-list-service.js';
import type { OrderListViewService } from './services/order-list-view-service.js';
import { savedViewActor } from './saved-view-actor.js';
import type { OrderExportService } from './services/order-export-service.js';
import type { OrderCommentService } from './services/order-comment-service.js';
import type { OrderComment } from './entities/order-comment.entity.js';
import type { OrderComment as OrderCommentView } from '@endora-commerce/contracts';
import type { OrderReorderService } from './services/order-reorder-service.js';
import type { OrderAmountDueService } from './services/order-amount-due-service.js';
import type { OrderOverpaymentReturnService } from './services/order-overpayment-return-service.js';
import type { OrderRefundMarkService } from './services/order-refund-mark-service.js';
import type { OrderCloneToQuoteService } from './services/order-clone-to-quote-service.js';
import type { OrderCreationAdminService } from './services/order-creation-admin-service.js';
import { orderLineRefs, type OrderLineVisibility } from './services/admin-product-visibility.js';
import { operatorAdminUserIdOf, resolveAdminUserId } from './admin-operator.js';
import { assertChannelAllowedForOrganization } from './services/organization-channel-gate.js';
import type { CustomerOrderCancellationService } from './services/order-cancellation-service.js';
import type { PurchaseConversionService } from './services/purchase-conversion-service.js';
import { Order } from './entities/order.entity.js';
import { orderCustomFieldsUpdateCommand } from './services/order-audit-state.js';
import { withProductSlugs } from './services/order-line-links.js';
import { withCurrentVariants } from './services/order-line-variants.js';
import { replyAfterCommittedWrite } from './services/committed-write-reply.js';
import {
  listExternalReferenceRows,
  toAdminExternalReference,
} from './services/order-external-reference-service.js';
import { serializeComment, serializeOrderForAdmin, serializeOrderForCustomer } from './order-response.js';
import { OrderTransitionEffect } from './entities/order-transition-effect.entity.js';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import type { PlatformLogger, RequireAdminFactory } from '@endora-commerce/platform/kernel';

export interface OrdersDeps {
  orderService: OrderService;
  /** Feature 038 — configurable lifecycle: status-graph CRUD + transition engine. */
  orderStatusGraphService: OrderStatusGraphService;
  orderTransitionService: OrderTransitionService;
  /** Feature 038 US2 — orders list query, saved views, CSV export. */
  orderListService: OrderListService;
  orderListViewService: OrderListViewService;
  orderExportService: OrderExportService;
  /** Feature 038 US5 — order comments. */
  orderCommentService: OrderCommentService;
  /** Feature 038 US6 — reorder. */
  orderReorderService: OrderReorderService;
  orderRefundMarkService: OrderRefundMarkService;
  /** Issue #3757 — what settled returns left to pay. */
  orderAmountDue: Pick<OrderAmountDueService, 'of' | 'secondPayment' | 'unmatchedPayments'>;
  /** Issue #3765 — what an operator gave back of a payment above the lowered amount. */
  orderOverpaymentReturns: Pick<OrderOverpaymentReturnService, 'record' | 'withdraw' | 'recordExtraPayment' | 'withdrawExtraPayment'>;
  /** Issue #3841 — which statuses count as sent, and whether sent pieces leave the stock. */
  orderStockSettings?: OrderStockSettings;
  /**
   * Issue #3841 — whether `inventory` is present, asked per read of an admin order: while it is
   * off, a waiting consume is no outstanding work and the cancel dialog names no stock. Absent,
   * the module counts as present.
   */
  inventoryPresent?: () => boolean;
  /** Feature 038 US7 — clone an order into a Quote Request. */
  orderCloneToQuoteService: OrderCloneToQuoteService;
  /** Feature 038 US3 — create an order on behalf of a customer. */
  orderCreationAdminService: OrderCreationAdminService;
  /** Spec 202 (FR-039) — the preview's line check against the administrator's visibility category. */
  productVisibility: OrderLineVisibility;
  /**
   * Feature 085 (US3) — the buyer cancelling an order they placed, and the
   * capability the buyer's surface renders that control from.
   */
  customerOrderCancellation: CustomerOrderCancellationService;
  /**
   * Issue #277 — the per-order claim on the GA4 `purchase` conversion, spent
   * by whichever storefront page the buyer sees the order on first.
   */
  purchaseConversion: PurchaseConversionService;
  /** The module's logger. */
  log?: PlatformLogger;
  /**
   * Feature 038 US3 — pricing engine, used by the read-only create-order
   * preview to resolve per-line prices for the chosen customer/channel.
   *
   * Required since issue #124: "absent" used to mean "preview every line from
   * the catalogue's legacy `defaultPrice` attribute", which is a price no price
   * list supports, on the form an operator is about to turn into an order.
   */
  pricingService: LinePricePort & LinePricesPort;
  /**
   * The same VAT authority `placeOrder` uses (issue #124). The preview used to
   * apply a hard-coded 23% — so it disagreed with the order it claims to mirror
   * in every deployment whose tax rules say anything else, and it kept quoting
   * that 23% with `taxes` switched off entirely.
   */
  resolveTaxRate: (input: {
    country: string | null;
    productType: string;
    vatStatus: string;
  }) => Promise<number>;
  emFactory: () => EntityManager;
  requireCustomer: (req: FastifyRequest, reply: unknown) => Promise<void>;
  requireAdmin: RequireAdminFactory;
  resolveCustomerContext: (req: FastifyRequest) => {
    customerAccountId: string;
    organizationId: string;
    impersonatorAdminUserId?: string | null;
    /** The member's role as the auth hook stamped it (feature 170, R-15). */
    organizationRoleId?: string | null;
  };
  /**
   * Optional gate — when provided, refuses to place an order when the
   * Customer's Organization is not `active`. Feature 026 US1 / US3.
   */
  assertOrganizationCanTransact?: (organizationId: string) => Promise<void>;
  /**
   * Feature 026 US6 — whether the admin orders list is scoped at all.
   * `{ allowAll: true }` ⇒ platform admin (no filter); otherwise the list is
   * confined to the ambient tenant reach (issue #305: a sales representative
   * reaches every organization nobody else governs).
   */
  resolveAdminOrdersScope?: (req: FastifyRequest) => Promise<{ allowAll: boolean }>;
  /**
   * The read models this surface resolves from the modules that own the rows
   * (feature 075). Each is a `lazyPort` handed down by `backend.ts`, so a
   * disabled owner answers 503 `MODULE_DISABLED` at the call rather than
   * returning rows from tables deactivation does not drop.
   */
  catalogProductRead: CatalogProductReadPort;
  /** The URL keys the buyer's order detail links its lines by. */
  catalogUrlKeys: Pick<CatalogProductUrlKeyReadPort, 'effectiveKeys'>;
  /** Feature 163 — the admin preview reports a line no longer available in the channel. */
  catalogProductAvailability: Pick<
    CatalogProductAvailabilityPort,
    'filterAvailable' | 'effectiveOrderRules' | 'effectiveTexts'
    | 'effectivePackagingUnitNames'
  >;
  customerAccountRead: CustomerAccountReadPort;
  organizationDetails: OrganizationDetailsPort;
  /**
   * The sanctioned bridge accessor the admin order preview checks a line's
   * assortment through, against the **body's** `salesChannelId` (feature 145,
   * FR-027, Principle XII). Required by the preview: when it is not wired the
   * route fails closed with 500 rather than treating "not wired" as "in
   * assortment".
   */
  salesChannelMembership?: SalesChannelMembershipPort;
  /**
   * The two method catalogues, as accessors. Both owners are deactivatable and
   * this module declares them `degrades-without` rather than as dependencies —
   * see `manifest.ts` — so presence is decided per request and `null` means
   * "there is no such catalogue here", which the preview quotes as no delivery
   * cost and no payment surcharge, the same figures it quotes for a request
   * that names neither.
   */
  deliveryMethodRead: () => DeliveryMethodReadPort | null;
  paymentMethodRead: () => PaymentMethodReadPort | null;
  /**
   * The invoice document behind an order. Both are accessors: `invoices` is
   * deactivatable and declares this module, so the edge is `degrades-without`
   * and presence is decided per request — `null` ⇒ no invoice surface.
   */
  invoiceRead: () => InvoiceReadPort | null;
  invoicePdf: () => InvoicePdfPort | null;
  /** Feature 055 — validates + persists Order custom-field values (via the Command Bus). */
  customFieldValues?: CustomFieldValuePort;
  /**
   * Feature 157 — `customFieldListFilterPort`: the Order custom fields the
   * admin list offers as filters. Absent ⇒ the list offers none.
   */
  customFieldListFilter?: CustomFieldListFilterPort;
  /** Feature 055 — audits the custom-field write co-transactionally when provided. */
  commandBus?: CommandBus;
  /**
   * `organizations`' permission port, resolved per request
   * (`module-composition.md` item 4a) — the buyer's reorder and clone gates
   * (`specs/170-organization-roles/` WP-16).
   */
  organizationPermissions: () => OrganizationPermissionPort;
}

/**
 * The organization permissions the buyer's order actions are judged by
 * (`specs/170-organization-roles/` WP-16, `contracts/storefront-api.md` §5).
 * Declared by `carts` and `quote_requests`; module-local constants, which the
 * permission inventory resolves.
 */
const CARTS_CREATE = 'carts.create';
const QUOTE_REQUESTS_CREATE = 'quote_requests.create';

export async function registerOrderRoutes(
  app: FastifyInstance,
  deps: OrdersDeps,
): Promise<void> {
  const { orderService, emFactory, requireCustomer, requireAdmin, resolveCustomerContext } = deps;
  const { assertOrganizationCanTransact } = deps;
  const customFieldValues = deps.customFieldValues;
  const commandBus = deps.commandBus;
  const orderStockView: OrderStockView = {
    settings: deps.orderStockSettings ?? DEFAULT_ORDER_STOCK_SETTINGS,
    inventoryPresent: deps.inventoryPresent ?? (() => true),
  };

  /**
   * An order as the buyer who is reading it sees it (feature 085, FR-018).
   *
   * Every buyer-facing read goes through here so the cancel capability is
   * carried on all of them and computed in one place. It is scoped to the
   * asking account, not to the order: an Organization Admin may read a
   * colleague's order and may not cancel it, and a control offered on that read
   * would disagree with the 404 the cancel route gives.
   */
  const serializeForBuyer = async (
    order: Order,
    customerAccountId: string,
  ): Promise<OrderResponse> =>
    serializeOrderForCustomer(emFactory(), order, customFieldValues, {
      customerCancellable: await deps.customerOrderCancellation.isCancellableByCustomer(
        order,
        customerAccountId,
      ),
    }, await deps.orderAmountDue.of(order));

  // --- Custom fields (feature 055) -------------------------------------
  // Narrow admin write for Order custom-field values. The write runs through
  // the Command Bus (audited by construction, Principle XIII); validation may
  // reject with a per-field 422. Only mounted when both deps are provided.
  //
  // Issue #399: the request names only the keys it changes — `validateAndMerge`
  // keeps every key the request leaves out and clears one it sends empty — and
  // the merge is made over the bag **read under the row lock**, held until the
  // Command commits. Orders carry no `version`, so without the lock another
  // writer of the bag (the system carry that fills empty fields right after an
  // order is created, which locks the row itself) could commit between this
  // read and this write and have its value overwritten by the stale bag.
  if (customFieldValues && commandBus) {
    app.patch<{ Params: { id: string } }>(
      '/api/v1/admin/orders/:id/custom-fields',
      { preHandler: requireAdmin('orders:write'), schema: { body: customFieldValuesSchema } },
      async (request) => {
        const patch = customFieldValuesSchema.parse(request.body);
        const orderId = request.params.id;
        if (!isUuidShape(orderId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Order not found.');
        const command = orderCustomFieldsUpdateCommand(orderId, patch, customFieldValues);
        try {
          const order = await commandBus.run(command);
          return { data: await serializeOrderForAdmin(emFactory(), order) };
        } catch (err) {
          if (isCustomFieldValidationFailure(err)) {
            throw new HttpError(
              422,
              ERROR_CODES.CUSTOM_FIELD_VALUE_INVALID,
              'One or more custom fields are invalid.',
              err.errors.map((e) => ({ path: e.field, issue: e.message })),
            );
          }
          throw err;
        }
      },
    );
  }

  // --- Customer surface -------------------------------------------------
  app.post(
    '/api/v1/orders',
    { preHandler: requireCustomer, schema: { body: placeOrderRouteRequestSchema } },
    async (request, reply) => {
      // Issue #2681 — `extensions` is the input of the storefront checkout's sections, handed to
      // the `order.place` Command's extension input and nothing else: each present hook module
      // receives its own slice, a key none claims is refused before anything is written, and the
      // placement request itself is the body without it. Additive: a body without it is placed
      // exactly as before. Who placed the order (`origin`) is decided from the request's actor in
      // `placeOrder`, never from the body; `extensions` is neither logged nor recorded here.
      const { extensions, ...body } = placeOrderRouteRequestSchema.parse(request.body);
      const ctx = resolveCustomerContext(request);
      if (assertOrganizationCanTransact) {
        try {
          await assertOrganizationCanTransact(ctx.organizationId);
        } catch (err) {
          if (err instanceof OrganizationCannotTransactError) {
            throw new HttpError(
              423,
              ERROR_CODES.FORBIDDEN,
              'Your Organization cannot transact in its current status.',
              { code: 'organization_cannot_transact', status: err.status },
            );
          }
          throw err;
        }
      }
      // The order's channel is the one **this request resolved** — header,
      // query, host map or the system default, in the resolver's own order —
      // and not the one the body names.
      //
      // `placeOrder` stamps `req.salesChannelId`, else the system default, and
      // this route used to hand it the body untouched. So a request that named
      // its channel the way every other storefront request does — with
      // `X-Sales-Channel` — and left the body field out was recorded on the
      // default channel, and took that channel's minimum order value, candidate
      // warehouses and order-number prefix
      // (test/contract/orders/place-order-request-channel.test.ts holds the
      // observation; test/integration/orders/place-order-request-channel-consequences.test.ts
      // holds those three reads). The reference storefront sent neither the
      // header nor the field on this call; it sends the header now
      // (`storefront/lib/api/orders.ts`).
      //
      // So the body field is a claim to be checked, not an instruction: equal
      // to the resolved channel it is redundant and accepted, different it is
      // refused — never silently overridden, because a client that believes it
      // is on another channel has a defect worth hearing about. The refusal is
      // here, ahead of the placement transaction, so nothing is written and the
      // basket survives. 422 with a `details.code`, the shape the minimum
      // order value refusal gave a body that parses and cannot be honoured
      // until it got a code of its own (`ORDER_BELOW_MINIMUM_VALUE`, issue
      // #86). The comparison ignores case: a UUID is the same id in either,
      // and a client echoing one in upper case has named the same channel.
      //
      // **What else holds, and where.** This makes the order's channel and the
      // request's channel one thing. Who may use that channel is not this
      // route's question: the kernel's channel-access step answers it before
      // any handler runs — a customer only on the channels their Organization
      // is assigned to (`specs/154-sales-channel-access/`). And the order is
      // placed from the basket **of** that channel: a customer holds one basket
      // per channel, created and priced on the channel it is used on, so its
      // assortment gate, its line prices and its promotions were answered for
      // the channel the order records. `placeOrder` reads that channel's basket
      // and refuses one of another channel with 422
      // `ORDER_SALES_CHANNEL_MISMATCH`, never repricing it.
      //
      // Admin order creation and the API-key intake call `placeOrder` from
      // their own services with the operator's chosen channel and the key's
      // bound one; neither passes through here, and neither changes.
      const requestChannel = getResolvedChannel(request);
      if (
        body.salesChannelId !== undefined &&
        body.salesChannelId.toLowerCase() !== requestChannel.id.toLowerCase()
      ) {
        throw new HttpError(
          422,
          ERROR_CODES.VALIDATION_FAILED,
          'The order names a sales channel other than the one this request was made on.',
          {
            code: 'order_sales_channel_mismatch',
            requestedSalesChannelId: body.salesChannelId,
            resolvedSalesChannelId: requestChannel.id,
          },
        );
      }
      // Issue #1320 — the basket is judged in the channel language the
      // request's `Accept-Language` asks for (`requestScopeLanguage`), the one
      // `POST /cart/items` judged its lines in. A content language, so not
      // `request.responseLanguage()`, which words the messages: a channel
      // language the interface does not offer (`de-DE` with only en/pl) used to
      // be judged at the channel's default here.
      const header = request.headers['accept-language'];
      const languageTag =
        header === undefined || header.length === 0 ? undefined : requestScopeLanguage(requestChannel, header);
      const order = await orderService.placeOrder(
        ctx,
        { ...body, salesChannelId: requestChannel.id },
        {
          language: await request.responseLanguage(),
          ...(languageTag ? { languageTag } : {}),
          ...(extensions !== undefined ? { caller: { extensions } } : {}),
        },
      );
      reply.status(201);
      return { data: await serializeForBuyer(order, ctx.customerAccountId) };
    },
  );

  // Read-only total preview for the active cart + chosen methods (feature 049).
  // The exact amount (incl. per-product VAT) is computed server-side so the
  // storefront can display it — e.g. for the inline Stripe Payment Element —
  // without re-deriving any pricing on the client.
  app.post(
    '/api/v1/orders/preview-total',
    { preHandler: requireCustomer, schema: { body: orderPreviewTotalRequestSchema } },
    async (request) => {
      const body = orderPreviewTotalRequestSchema.parse(request.body);
      const ctx = resolveCustomerContext(request);
      // The preview is for the channel the buyer is on, so it refuses a method
      // that channel does not offer — the same answer the placement will give.
      const requestChannel = getResolvedChannel(request);
      // Issue #1373 — the basket is judged in the channel language the
      // request's `Accept-Language` asks for (`requestScopeLanguage`), as
      // `POST /cart/items` judged its lines and `POST /orders` places them; not
      // in `request.responseLanguage()`, which only words the messages.
      const header = request.headers['accept-language'];
      const languageTag =
        header === undefined || header.length === 0 ? undefined : requestScopeLanguage(requestChannel, header);
      const totals = await orderService.previewTotal(
        ctx,
        { ...body, salesChannelId: requestChannel.id },
        { language: await request.responseLanguage(), ...(languageTag ? { languageTag } : {}) },
      );
      return { data: totals };
    },
  );

  app.get('/api/v1/orders', { preHandler: requireCustomer }, async (request) => {
    const ctx = resolveCustomerContext(request);
    const orders = await orderService.listForCustomer(ctx);
    const em = emFactory();
    const cancellable = await deps.customerOrderCancellation.cancellableOrderIds(
      orders,
      ctx.customerAccountId,
    );
    return {
      data: await Promise.all(
        orders.map((o) =>
          serializeOrderForCustomer(em, o, customFieldValues, {
            customerCancellable: cancellable.has(o.id),
          }),
        ),
      ),
      pagination: { cursor: null, hasMore: false, limit: 50 },
    };
  });

  app.get<{ Params: { id: string } }>(
    '/api/v1/orders/:id',
    { preHandler: requireCustomer },
    async (request) => {
      const ctx = resolveCustomerContext(request);
      const order = await orderService.getById(request.params.id, ctx);
      const detail = await serializeForBuyer(order, ctx.customerAccountId);
      // On the channel the page is read on, not the order's: that is where a link is opened.
      const channel = getResolvedChannel(request);
      const languageCode = requestScopeLanguage(channel, request.headers['accept-language']);
      const items = await withProductSlugs(
        { availability: deps.catalogProductAvailability, urlKeys: deps.catalogUrlKeys },
        detail.items,
        {
          channelId: channel.id,
          languageCode,
          audience: productAudienceOf(request),
        },
      );
      return { data: await withCurrentVariants(deps.catalogProductRead, { ...detail, items }, languageCode) };
    },
  );

  /**
   * The buyer cancels an order they placed (feature 085, US3 / FR-013).
   *
   * `POST`, and immediate: the owner's wording is that the customer cancels,
   * so there is no approval step, no pending-cancellation state and no staff
   * queue. Everything the refusal rules and the ownership scope are lives in
   * the service; the route is the seam.
   *
   * There is no request body — the target status is not the buyer's to choose.
   */
  app.post<{ Params: { id: string } }>(
    '/api/v1/orders/:id/cancel',
    { preHandler: requireCustomer },
    async (request) => {
      const ctx = resolveCustomerContext(request);
      const order = await deps.customerOrderCancellation.cancelByCustomer(
        request.params.id,
        ctx.customerAccountId,
      );
      // The cancellation is committed: a failure reading the response back
      // must not be answered as a failure of the cancellation.
      return replyAfterCommittedWrite(
        order,
        () => serializeForBuyer(order, ctx.customerAccountId),
        deps.log,
      );
    },
  );

  /**
   * Claim this order's GA4 `purchase` conversion (issue #277).
   *
   * The storefront asks before it fires the tag and fires only on `true`, so
   * one order is reported once however many times the buyer opens it, on
   * however many devices. Everything about *whether* the order may be counted
   * at all — a declined gateway payment, a refund, a bank transfer that has
   * not cleared — is the storefront's own eligibility rule and is settled
   * before this is called; this route answers one question, "has anyone
   * counted it yet".
   *
   * `POST`, because it spends the claim. Scoped through `getById`, which 404s
   * for an order this buyer may not read, so nobody can burn a stranger's
   * conversion.
   *
   * There is no request body and no side effect on the order.
   */
  app.post<{ Params: { id: string } }>(
    '/api/v1/orders/:id/purchase-conversion',
    { preHandler: requireCustomer },
    async (request) => {
      const ctx = resolveCustomerContext(request);
      const order = await orderService.getById(request.params.id, ctx);
      const counted = await deps.purchaseConversion.claim(order.id);
      return { data: { counted } };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/orders/:id/invoice',
    { preHandler: requireCustomer, config: { streamingResponse: true } },
    async (request, reply) => {
      const ctx = resolveCustomerContext(request);
      const order = await orderService.getById(request.params.id, ctx);
      // `invoices` is deactivatable and declares this module, so the edge is
      // `degrades-without`: with the module absent there is no invoice document
      // and the answer is the same one an order that has not been invoiced yet
      // already gets.
      const invoiceRead = deps.invoiceRead();
      const invoicePdf = deps.invoicePdf();
      // Issue #1341: the order's newest ready **invoice**, chosen by kind. The
      // newest document of any kind may be a proforma or a correction, and the
      // buyer reaches those through `GET /api/v1/orders/:id/invoices`.
      const invoice = invoiceRead
        ? (await invoiceRead.listForOrder(order.id)).find(
            (candidate) => candidate.kind === 'invoice' && candidate.status === 'ready',
          )
        : undefined;
      if (!invoice || !invoicePdf) {
        throw new HttpError(
          404,
          ERROR_CODES.INVOICE_NOT_READY,
          'Invoice is not ready yet.',
        );
      }
      // Rendered from the invoice template, as the admin and the per-invoice
      // downloads are; `pdfAssetId` is never set, so the stored-asset path this
      // replaced always fell through to a stub.
      const pdfBytes = Buffer.from(await invoicePdf.renderInvoice(invoice.id));
      reply.header('content-type', 'application/pdf');
      reply.header(
        'content-disposition',
        `attachment; filename="${invoice.number.replace(/[/\\]/g, '-')}.pdf"`,
      );
      return reply.send(pdfBytes);
    },
  );

  // --- Admin surface ----------------------------------------------------

  // Resolve the sales-rep org scope (feature 026 US6). `undefined` ⇒ no
  // scoping (platform admin sees all). Whether to scope is the resolver's
  // answer; *what* the scope is, the ambient tenant context's (issue #305): a
  // sales representative reaches every organization nobody else governs.
  const resolveListScope = async (request: FastifyRequest): Promise<OrderListScope | undefined> => {
    if (!deps.resolveAdminOrdersScope) return undefined;
    const scope = await deps.resolveAdminOrdersScope(request);
    return scope.allowAll ? undefined : orderListScopeFor();
  };

  /**
   * Load an order for an admin route that names one, through the tenant guard.
   *
   * `Order` is `@OrgScoped`, so this read carries the `org` global filter
   * (feature 050): a scoped admin's request runs in `allowed-set` mode — the
   * request scope hook derives it from the very same `resolveAdminOrdersScope`
   * the list and the export use — and an order outside that set is not
   * returned. **An order the caller may not see is therefore answered exactly
   * as one that does not exist**, which is the answer the list already gives by
   * omitting the row, and the answer `OrderService.#scopedOrderWhere` already
   * documents for the customer surface: 404, never 403, so the refusal does not
   * disclose that the order is there.
   *
   * Routes below that reach an order's *children* need this, because those
   * children carry no organization column and no filter of their own —
   * `OrderComment` and `Invoice` are `@TransitivelyScoped`, which attaches none
   * — so a read keyed only on `orderId` answers for every order on the platform.
   * Routes that already load the order themselves are covered by the same
   * filter and do not call this.
   */
  const loadScopedAdminOrder = async (orderId: string): Promise<Order> => {
    if (!isUuidShape(orderId)) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    const order = await emFactory().findOne(Order, { id: orderId });
    if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    return order;
  };

  /**
   * Refuse an admin action taken *for a customer* when the caller's assignment
   * scope does not reach that customer's organization.
   *
   * Neither route this guards names an order, which is why the route sweep
   * flagged them: an INSERT is not filtered by MikroORM, and the preview reads
   * a **price** rather than a row. Measured, both are nonetheless refused
   * today — through the *customer* rather than the order, because
   * `CustomerAccount` is `@OrgScoped` as well, so `customerAccountRead.findById`
   * comes back empty for a scoped caller and each route raises its own 404. The
   * door was shut; what was missing was anyone deciding to shut it.
   *
   * That is not the redundant restatement a route-level compare would be on the
   * order-keyed routes, where it would re-read the very row the transition
   * service reads, through the very filter that already answered. This compares
   * against `resolveAdminOrdersScope` **independently of how the read below it
   * is implemented**: `customerAccountRead` is a port another module owns, and
   * on the day that implementation resolves a customer through raw SQL or under
   * a widened scope, this is the line still standing.
   *
   * Which matters most on the preview. It resolves the same negotiated,
   * per-organization, per-customer-group price list a real order would, and it
   * persists nothing — so it is the cheapest possible read of terms the caller
   * may not read. In B2B those terms are among the most sensitive figures the
   * platform holds: a rival distributor's discount curve outlives the order
   * that would have followed it.
   *
   * The refusal is **403, not the 404** the order-keyed routes give, and not
   * the 404 these two gave by accident. There is no order here whose existence
   * a status code could disclose; the subject is the caller's authority over an
   * organization they named themselves, in the body of their own request. A 403
   * says that and is actionable — the operator learns to ask for the
   * assignment — where "Customer account not found." sends them looking for a
   * typo in an id they are reading off their own screen.
   *
   * It discloses nothing the 404 did not: for a scoped caller an absent
   * customer, a customer with no organization, and a customer in an
   * organization they are not assigned to all get that one answer, so the
   * status code is no probe for which account ids exist. A platform
   * administrator keeps each route's own 404/422, and the branch deciding which
   * applies is `allowAll` — the shape `resolveAdminOrdersScope` returns — never
   * a role code read here.
   */
  const assertCustomerInScope = async (
    request: FastifyRequest,
    customerAccountId: string,
  ): Promise<void> => {
    const scope = await resolveListScope(request);
    if (!scope) return;
    const customer = await deps.customerAccountRead.findById(customerAccountId);
    if (!customer?.organizationId || !(await orgInScope(customer.organizationId))) {
      throw new HttpError(
        403,
        ERROR_CODES.FORBIDDEN,
        'You may only act for customers in the organizations assigned to you.',
        { code: 'customer_outside_assignment_scope' },
      );
    }
  };

  /**
   * A custom-field filter the list does not offer is the caller's mistake:
   * 400, naming the first refused key (the sentence interpolates it) and all of
   * them. Everything else is rethrown untouched.
   */
  const refuseUnavailableCustomFieldFilter = (error: unknown): never => {
    if (isCustomFieldFilterUnavailableFailure(error)) {
      throw new HttpError(400, ERROR_CODES.CUSTOM_FIELD_FILTER_UNAVAILABLE, error.message, {
        key: error.keys[0] ?? '',
        keys: [...error.keys],
      });
    }
    throw error;
  };

  // Feature 157 — the Order custom fields the list offers as filters.
  app.get(
    '/api/v1/admin/orders/custom-field-filters',
    { preHandler: requireAdmin('orders:read') },
    async () => ({ data: (await deps.customFieldListFilter?.listFilterable('order')) ?? [] }),
  );

  app.get(
    '/api/v1/admin/orders',
    { preHandler: requireAdmin('orders:read'), schema: { querystring: adminOrdersListQuerySchema } },
    async (request) => {
      const query = adminOrdersListQuerySchema.parse(request.query);
      const scope = await resolveListScope(request);
      const result = await deps.orderListService
        .list(query, scope, await request.responseLanguage())
        .catch(refuseUnavailableCustomFieldFilter);
      return {
        data: result.rows,
        pagination: { page: query.page, pageSize: query.pageSize, total: result.total },
        counts: result.counts,
        // Feature 085 (FR-021) — the money axis, as its own map. `paid` is a
        // shipped order status code as well as a payment status, so folding the
        // two axes into `counts` would add two populations under one key.
        paymentStatusCounts: result.paymentStatusCounts,
      };
    },
  );

  app.get(
    '/api/v1/admin/orders/export',
    {
      preHandler: requireAdmin('orders:read'),
      schema: { querystring: adminOrdersListQuerySchema },
      config: { streamingResponse: true },
    },
    async (request, reply) => {
      const query = adminOrdersListQuerySchema.parse(request.query);
      const scope = await resolveListScope(request);
      const { csv, rowCount, truncated } = await deps.orderExportService
        .exportCsv(query, scope)
        .catch(refuseUnavailableCustomFieldFilter);
      reply.header('content-type', 'text/csv; charset=utf-8');
      reply.header('content-disposition', 'attachment; filename="orders.csv"');
      reply.header('x-export-row-count', String(rowCount));
      if (truncated) reply.header('x-export-truncated', 'true');
      return reply.send(csv);
    },
  );

  // Bulk status change. **Per item, not all-or-nothing** — and the assignment
  // scope is one more per-item reason rather than an exception to that shape.
  // Every other refusal this route can give (no such edge in the graph, a
  // terminal source, no such order) is already reported per order while the
  // rest of the batch applies, so a caller reads `changed` and `skipped` to
  // learn what happened and never has to infer it. Refusing the whole call on
  // one out-of-scope member would also hand a scoped admin an existence
  // oracle: "the batch failed" would say that one of these ids is an order
  // somebody else's, which is exactly what the 404 on the single-order route
  // refuses to say. An out-of-scope order is reported as `not_found`, the same
  // reason a nonexistent one gets — `classifySkip` reaches that answer through
  // the tenant filter, not through a branch of its own.
  //
  // **`skipped` means the order did not move** (`specs/142-order-transition-atomicity/`).
  // `apply` decides every refusal before it writes, and nothing it runs after
  // the commit can fail the call, so a throw caught below is always about an
  // order whose status is unchanged. It used not to be: a release that failed
  // after the status had flushed listed a *cancelled* order here as `terminal`.
  app.post(
    '/api/v1/admin/orders/bulk/status',
    { preHandler: requireAdmin('orders:write'), schema: { body: bulkOrderStatusRequestSchema } },
    async (request) => {
      const body = bulkOrderStatusRequestSchema.parse(request.body);
      const adminUserId = resolveAdminUserId(request);
      const actor = adminUserId
        ? ({ kind: 'admin', adminUserId } as const)
        : ({ kind: 'system', source: 'checkout' } as const);
      const changed: string[] = [];
      const skipped: Array<{ orderId: string; reason: 'invalid_transition' | 'terminal' | 'not_found' }> = [];
      for (const orderId of body.orderIds) {
        try {
          await deps.orderTransitionService.apply(orderId, body.toStatusCode, actor, body.reason ?? null);
          changed.push(orderId);
        } catch (err) {
          skipped.push({ orderId, reason: await classifySkip(err, orderId) });
        }
      }
      return { data: { changed, skipped } };
    },
  );

  app.post(
    '/api/v1/admin/orders/bulk/print-invoices',
    {
      preHandler: requireAdmin('orders:read'),
      schema: { body: bulkPrintInvoicesRequestSchema },
      config: { streamingResponse: true },
    },
    async (request, reply) => {
      const body = bulkPrintInvoicesRequestSchema.parse(request.body);
      const invoiceRead = deps.invoiceRead();
      const invoicePdf = deps.invoicePdf();
      if (!invoiceRead || !invoicePdf) {
        // Same `degrades-without` answer as the customer download: with
        // `invoices` absent there are no documents to print.
        throw new HttpError(404, ERROR_CODES.INVOICE_NOT_READY, 'Invoice is not ready yet.');
      }
      // Resolve the requested orders through the tenant guard before the
      // documents are resolved. `Invoice` is scoped transitively through
      // `Order` and so carries no filter of its own: a read keyed only on
      // `orderId` returns the number, the total and the currency for every
      // order named, whether or not the caller may see it. An id the filter
      // drops contributes no page — the same answer this route already gives
      // for an order that has no invoice.
      const visibleOrders = await emFactory().find(Order, { id: { $in: body.orderIds } });
      const invoices = await invoiceRead.listForOrders(visibleOrders.map((o) => o.id));
      const pdf = Buffer.from(
        invoicePdf.renderBulk(
          invoices.map((i) => ({ invoiceNumber: i.number, total: i.total, currency: i.currency })),
        ),
      );
      reply.header('content-type', 'application/pdf');
      reply.header('content-disposition', 'attachment; filename="invoices.pdf"');
      return reply.send(pdf);
    },
  );

  // --- Saved list views (feature 038 US2; `specs/147-saved-views/`) ----
  // The actor comes from the request's tenant context (`./saved-view-actor.ts`),
  // derived exactly as the product and quote request lists derive theirs —
  // not from `resolveAdminOrdersScope`, which answers "no restriction" when a
  // composition does not provide it. It is read on every route, the list
  // included, because `isPlatformAdmin` decides `canModify`.
  app.get('/api/v1/admin/orders/list-views', { preHandler: requireAdmin('orders:read') }, async () => {
    const views = await deps.orderListViewService.listFor(savedViewActor());
    return { data: views };
  });

  app.post(
    '/api/v1/admin/orders/list-views',
    { preHandler: requireAdmin('orders:read'), schema: { body: createOrderSavedViewRequestSchema } },
    async (request, reply) => {
      const actor = savedViewActor();
      const body = createOrderSavedViewRequestSchema.parse(request.body);
      const view = await deps.orderListViewService.create(actor, body);
      reply.code(201);
      return { data: view };
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/v1/admin/orders/list-views/:id',
    { preHandler: requireAdmin('orders:read'), schema: { body: updateOrderSavedViewRequestSchema } },
    async (request) => {
      const actor = savedViewActor();
      const body = updateOrderSavedViewRequestSchema.parse(request.body);
      const view = await deps.orderListViewService.update(request.params.id, actor, body);
      return { data: view };
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/orders/list-views/:id',
    { preHandler: requireAdmin('orders:read') },
    async (request) => {
      const actor = savedViewActor();
      await deps.orderListViewService.remove(request.params.id, actor);
      return { data: { deleted: request.params.id } };
    },
  );

  /** Classify why a bulk transition was skipped for one order. */
  async function classifySkip(
    err: unknown,
    orderId: string,
  ): Promise<'invalid_transition' | 'terminal' | 'not_found'> {
    // Every reason this returns is a statement about the order. A module that
    // is off is a statement about the platform, and reporting one hundred
    // orders as `invalid_transition` sends the operator to the status graph to
    // look for a rule that was never the problem.
    // A module being off no longer refuses a transition — the release it owes
    // waits for it — so this is reached only in the instant a module is
    // switched off under a follow-up that had already found it present.
    rethrowIfModuleDisabled(err);
    if (err instanceof HttpError && err.code === ERROR_CODES.ORDER_NOT_FOUND) return 'not_found';
    if (!isUuidShape(orderId)) return 'not_found';
    const order = await emFactory().findOne(Order, { id: orderId });
    if (!order) return 'not_found';
    const graph = await deps.orderStatusGraphService.loadGraph();
    return graph.isTerminal(order.status) ? 'terminal' : 'invalid_transition';
  }

  // Create an order on behalf of a customer (feature 038 US3).
  app.post(
    '/api/v1/admin/orders',
    { preHandler: requireAdmin('orders:write'), schema: { body: adminCreateOrderRequestSchema } },
    async (request, reply) => {
      const body = adminCreateOrderRequestSchema.parse(request.body);
      // Decided here rather than left to whatever the creation service happens
      // to read: the row this route writes carries its organization inward, and
      // an INSERT passes through no filter on the way.
      await assertCustomerInScope(request, body.customerAccountId);
      const order = await deps.orderCreationAdminService.create(operatorAdminUserIdOf(request), body, {
        language: await request.responseLanguage(),
      });
      reply.code(201);
      return { data: await serializeOrderForAdmin(emFactory(), order) };
    },
  );

  // Read-only pricing preview for the create-order form (US3). Mirrors
  // placeOrder's loads + totals math (order-service.ts) so the previewed
  // summary matches the order that will be created. Creates nothing.
  app.post(
    '/api/v1/admin/orders/preview',
    { preHandler: requireAdmin('orders:write'), schema: { body: adminOrderPreviewRequestSchema } },
    async (request) => {
      const body = adminOrderPreviewRequestSchema.parse(request.body);
      // Feature 155 (FR-038) — first, before any line is read or evaluated.
      assertWithinAdminOrderItemBound(body.items.length);
      // Before any price is resolved, and before the customer read below that
      // currently refuses first. See `assertCustomerInScope`: this route quotes
      // negotiated terms and persists nothing, which makes it the cheapest read
      // of a price list the caller may not read.
      await assertCustomerInScope(request, body.customerAccountId);
      // Spec 202 (FR-039, research R-23 decision 3) — the refusal create answers, not a per-line
      // message, before any price or membership is read.
      await deps.productVisibility.assertLinesInCategory(
        { kind: 'admin', adminUserId: operatorAdminUserIdOf(request) },
        orderLineRefs(body.items),
      );
      const em = emFactory();

      const customer = await deps.customerAccountRead.findById(body.customerAccountId);
      if (!customer) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Customer account not found.');
      if (!customer.organizationId) {
        throw new HttpError(422, ERROR_CODES.VALIDATION_FAILED, 'Customer has no organization.');
      }
      const salesChannelMembership = deps.salesChannelMembership;
      if (!salesChannelMembership) {
        throw new HttpError(
          500,
          ERROR_CODES.INTERNAL,
          'Order preview requires the salesChannelMembership port, which is not wired.',
        );
      }
      // Issue #515 — the refusal creating this order would raise: the channel
      // must be one of the customer's Organization's active assigned channels.
      // An unassigned, inactive or nonexistent channel gets the one answer, so
      // the form is never shown totals for an order it cannot create.
      await assertChannelAllowedForOrganization(
        salesChannelMembership,
        customer.organizationId,
        body.salesChannelId,
      );
      // Exactly the channel the operator chose: it is the one pricing reads and
      // the one assortment is checked against. A stale id is refused, never
      // replaced by another active channel (feature 145, research R-7) — a
      // preview priced on one channel and checked against another answers
      // neither question. Past the gate above the row exists; the 404 is the
      // answer to a channel deleted between the two reads.
      if (!isUuidShape(body.salesChannelId)) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Sales channel not found.');
      const salesChannel = await em.findOne(SalesChannel, { id: body.salesChannelId });
      if (!salesChannel) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Sales channel not found.');
      const organization = await deps.organizationDetails.findById(customer.organizationId);
      // The refusal creating this order would raise, so the form is not shown
      // totals for a method the customer's Organization may not use. Only the
      // methods the form has chosen so far are judged.
      await orderService.assertMethodsAllowedForOrganization({
        organizationId: customer.organizationId,
        deliveryMethodId: body.deliveryMethodId,
        paymentMethodId: body.paymentMethodId,
      });
      const deliveryMethodRead = deps.deliveryMethodRead();
      const paymentMethodRead = deps.paymentMethodRead();
      const deliveryMethod =
        body.deliveryMethodId && deliveryMethodRead
          ? await deliveryMethodRead.findById(body.deliveryMethodId)
          : null;
      const paymentMethod =
        body.paymentMethodId && paymentMethodRead
          ? await paymentMethodRead.findById(body.paymentMethodId)
          : null;

      // The create form narrows its two method selects to the chosen channel;
      // this is the refusal behind that narrowing, and the same one creating
      // the order would raise.
      await assertMethodsOfferedInChannel(deps, {
        salesChannelId: salesChannel.id,
        deliveryMethodId: deliveryMethod?.id,
        paymentMethodId: paymentMethod?.id,
      });

      const currency = salesChannel.defaultCurrency;
      const customerGroupId = customer.customerGroupId ?? organization?.customerGroupId ?? null;

      const lines: Array<{
        productId: string;
        variantId: string | null;
        quantity: number;
        unitPrice: string;
        currency: string;
        lineTotal: number;
        /** Feature 159 — the rate the line is taxed at; priced lines only. */
        taxRate?: number;
        unavailable?: boolean;
      }> = [];
      /** Each priced line with its product tax class (VAT resolves the way `placeOrder` resolves it). */
      const pricedLines: Array<{ line: (typeof lines)[number]; productType: string; unitPrice: string }> =
        [];
      const messages: Array<{ productId: string; code: string; minimum?: number }> = [];

      // One product read and one channel-membership read per preview (feature
      // 145). `liveOnly`: a soft-deleted product is unavailable everywhere
      // (feature 163 FR-001) and admin order create refuses it with `404
      // PRODUCT_NOT_FOUND`, so it has no row here and takes step 1,
      // `PRODUCT_NOT_FOUND`, never the assortment code (issue #820; spec 145
      // R-7 as amended).
      const uniqueIds = [...new Set(body.items.map((it) => it.productId))];
      const productsById = new Map(
        (await deps.catalogProductRead.findByIds(uniqueIds, { liveOnly: true })).map(
          (p) => [p.id, p] as const,
        ),
      );
      const organizationId = customer.organizationId;
      // Assortment is only asked about the ids that exist and the customer may
      // see: visibility outranks assortment, one message per line.
      const idsToCheck = uniqueIds.filter(
        (id) =>
          previewLineAvailability({
            product: productsById.get(id) ?? null,
            organizationId,
            inChannel: true,
          }).available,
      );
      const members =
        idsToCheck.length > 0
          ? await salesChannelMembership.filterEntityIdsInChannel(
              body.salesChannelId,
              'product',
              idsToCheck,
            )
          : [];
      // Feature 163 — a member that is not available in the channel now
      // (switched off at the channel's default language — the operator's, N2 —,
      // outside its window, or outside the channel's audience rule) is reported
      // as not offered in the channel: the order placement would refuse it.
      const availableHere =
        members.length > 0
          ? await deps.catalogProductAvailability.filterAvailable(members, {
              channelId: body.salesChannelId,
              languageCode: null,
              audience: customerAudience(organizationId),
            })
          : new Set<string>();
      // Spec 202 FR-091 (Q3 a) — a product absent from the channel only because its website rule
      // leaves it out is offered here, as admin order create accepts it: judged as if it were a
      // member (window, audience and channel status still apply). Every other non-member is
      // reported as not offered, as today.
      const memberSet = new Set(members);
      const nonMembers = idsToCheck.filter((id) => !memberSet.has(id));
      const admittedHere =
        nonMembers.length > 0
          ? await deps.catalogProductAvailability.filterAvailable(nonMembers, {
              channelId: body.salesChannelId,
              languageCode: null,
              audience: customerAudience(organizationId),
              admitRuleExcluded: true,
            })
          : new Set<string>();
      const inChannel = new Set([
        ...members.filter((id) => availableHere.has(id)),
        ...nonMembers.filter((id) => admittedHere.has(id)),
      ]);

      // Steps 1–4 per line, first match wins; an orderable line keeps its price.
      type EvaluatedLine =
        | { item: (typeof body.items)[number]; code: string; currency: string }
        | {
            item: (typeof body.items)[number];
            code: null;
            product: NonNullable<ReturnType<typeof productsById.get>>;
            unitPrice: string;
            currency: string;
          };
      const evaluated: EvaluatedLine[] = [];
      // Feature 160 — the orderable lines are priced in **one** batched call
      // (it was one `resolveLinePrice` per line), on the cart's chain: a line no
      // price book prices is unpriced, as the cart refuses it — there is no
      // `defaultPrice` fallback any more (FR-018), so preview == order.
      const availableByIndex = new Map<number, NonNullable<ReturnType<typeof productsById.get>>>();
      for (const [index, it] of body.items.entries()) {
        const product = productsById.get(it.productId) ?? null;
        const availability = previewLineAvailability({
          product,
          organizationId,
          inChannel: inChannel.has(it.productId),
        });
        if (availability.available && product) availableByIndex.set(index, product);
      }
      const resolvedByIndex =
        availableByIndex.size > 0
          ? await deps.pricingService.resolveLinePrices({
              lines: [...availableByIndex].map(([index, product]) => ({
                key: String(index),
                product,
                variantId: body.items[index]!.variantId ?? null,
                quantity: body.items[index]!.quantity,
              })),
              context: {
                organization: organization ?? null,
                customerGroupId,
                salesChannel,
              },
            })
          : new Map();
      for (const [index, it] of body.items.entries()) {
        const product = availableByIndex.get(index);
        if (!product) {
          const availability = previewLineAvailability({
            product: productsById.get(it.productId) ?? null,
            organizationId,
            inChannel: inChannel.has(it.productId),
          });
          evaluated.push({
            item: it,
            code: availability.available ? 'PRODUCT_NOT_FOUND' : availability.code,
            currency,
          });
          continue;
        }
        const resolved = resolvedByIndex.get(String(index)) ?? null;

        // Quote-only products (displayMode 'none') cannot be ordered directly —
        // CartService rejects them at add time, so the preview flags them.
        if (resolved && resolved.displayMode === 'none') {
          evaluated.push({ item: it, code: 'QUOTE_ONLY', currency: resolved.currency });
          continue;
        }
        // `null` is `price_lists` answering "no tier prices it"; an absent
        // `price_lists` never reaches here, because resolving the port above
        // throws `MODULE_DISABLED` (issue #124).
        if (!resolved) {
          evaluated.push({ item: it, code: 'UNPRICED', currency });
          continue;
        }
        evaluated.push({
          item: it,
          code: null,
          product,
          // Four places, unrounded, as the cart carries it (owner ruling of
          // 2026-10-25); the line total below is the one rounding.
          unitPrice: unitPriceHalfUp(resolved.amount),
          currency: resolved.currency,
        });
      }

      // There is no stored basket in admin preview: these are the prices the
      // working basket would carry. Check both before totaling any amounts.
      const priced = evaluated.filter((entry) => entry.code === null);
      if (deliveryMethod) assertDeliveryCurrency(currency, deliveryMethod.currency, priced);
      assertLineCurrencies(currency, priced);
      // Step 5 (feature 155, FR-009, FR-035): the minimum, judged only over the
      // lines that passed steps 1–4 — a line with an earlier code counts toward
      // no total and never carries a minimum. Creating the order would refuse
      // a marked line, so it is priced like any other unavailable line.
      // Feature 163 (FR-100) — judged on the order channel's minimum, not the global one.
      const orderableIds = [...new Set(evaluated.flatMap((e) => (e.code === null ? [e.product.id] : [])))];
      const channelRules =
        orderableIds.length > 0
          ? await deps.catalogProductAvailability.effectiveOrderRules(orderableIds, body.salesChannelId)
          : new Map<string, { minOrderQuantity: number | null; returnable: boolean }>();
      const belowMinimum = previewBelowMinimums(
        evaluated.map((e) =>
          e.code === null
            ? { product: withChannelOrderRules([e.product], channelRules)[0]!, quantity: e.item.quantity }
            : null,
        ),
      );

      const unavailableLine = (entry: EvaluatedLine) => ({
        productId: entry.item.productId,
        variantId: entry.item.variantId ?? null,
        quantity: entry.item.quantity,
        unitPrice: '0',
        currency: entry.currency,
        lineTotal: 0,
        unavailable: true,
      });
      for (const [index, entry] of evaluated.entries()) {
        const it = entry.item;
        if (entry.code !== null) {
          messages.push({ productId: it.productId, code: entry.code });
          lines.push(unavailableLine(entry));
          continue;
        }
        const minimum = belowMinimum.get(index);
        if (minimum !== undefined) {
          messages.push({ productId: it.productId, code: 'BELOW_MINIMUM_QUANTITY', minimum });
          lines.push(unavailableLine(entry));
          continue;
        }
        const { product, unitPrice } = entry;
        const priced: (typeof lines)[number] = {
          productId: it.productId,
          variantId: it.variantId ?? null,
          quantity: it.quantity,
          unitPrice,
          currency: entry.currency,
          lineTotal: Number(lineAmountHalfUp(unitPrice, it.quantity)),
        };
        lines.push(priced);
        pricedLines.push({ line: priced, productType: product.type, unitPrice });
      }

      // Keep unavailable-line diagnostics ahead of surcharge validation: a
      // working basket with no orderable lines cannot reach monetary totals.
      if (paymentMethod && pricedLines.length > 0) assertPaymentSurchargeCurrency(paymentMethod, currency, priced);

      // VAT from the same authority `placeOrder` uses, per product tax class —
      // not the flat 23% this endpoint used to apply (issue #124). That constant
      // was the preview's own invention: it disagreed with the order it claims
      // to mirror wherever the deployment's tax rules said anything else, and it
      // went on quoting a rate with `taxes` switched off, which is precisely
      // when nobody could tell it was wrong.
      const vatStatus = organization?.vatStatus ?? 'vat_payer';
      const taxCountry = organization?.registeredAddress?.country ?? null;
      const rateByProductType = await taxRatesByProductType(
        { vatStatus, country: taxCountry },
        pricedLines.map((p) => p.productType),
        deps.resolveTaxRate,
      );
      // Feature 159 (FR-060) — the create screen sums a group's VAT from these.
      for (const { line, productType } of pricedLines) line.taxRate = rateByProductType.get(productType) ?? 0;
      // The totals placement computes, with the same function (issue #417): VAT
      // per rate on the sum of the nets at that rate (`vatByRate`), rounded once
      // per rate, and the total rounded once.
      const money = orderTotalsMoney({
        lines: pricedLines.map(({ line, productType, unitPrice }) => ({
          unitPrice,
          quantity: line.quantity,
          taxRate: rateByProductType.get(productType) ?? 0,
        })),
        deliveryTotal: deliveryMethod ? deliveryMethod.cost : 0,
        paymentSurcharge: pricedLines.length > 0 ? (paymentMethod?.additionalPrice ?? '0') : 0,
        discountTotal: 0,
      });

      return {
        data: {
          lines,
          summary: {
            ...orderSummaryNumbers(money),
            currency,
          },
          messages,
        },
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id',
    { preHandler: requireAdmin('orders:read') },
    async (request) => {
      const em = emFactory();
      if (!isUuidShape(request.params.id)) {
        throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      }
      const order = await em.findOne(Order, { id: request.params.id });
      if (!order) {
        throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      }
      // Admin detail view: enrich with the linked organization + customer basics
      // so operators can handle the order without leaving the page.
      const [organization, customer] = await Promise.all([
        deps.organizationDetails.findById(order.organizationId),
        deps.customerAccountRead.findById(order.placedByCustomerAccountId),
      ]);
      const data: AdminOrderDetail = {
        ...(await withCurrentVariants(
          deps.catalogProductRead,
          await serializeAdminOrder(em, order, deps.orderAmountDue, orderStockView),
          await request.responseLanguage(),
        )),
        organization: organization
          ? {
              id: organization.id,
              name: organization.name,
              legalName: organization.legalName ?? null,
              taxId: organizationCompanyTaxId(organization),
              isPersonal: organization.isPersonal,
              vatStatus: organization.vatStatus,
            }
          : null,
        customer: customer
          ? {
              id: customer.id,
              firstName: customer.firstName,
              lastName: customer.lastName,
              email: customer.email,
            }
          : null,
        // Issue #1030 — what each external system reported about the order.
        // The order was read through the tenant filter above; the entries are
        // org-scoped too, so a scoped admin reads only their own.
        externalReferences: (await listExternalReferenceRows(em, order.id)).map(toAdminExternalReference),
      };
      return { data };
    },
  );

  /**
   * Per-order status change.
   *
   * This route and its bulk twin carry `requireAdmin('orders:write')` and no
   * scope argument, and that is not the hole it reads as: the transition
   * service reaches the order with `em.findOne(Order, …)`, `Order` is
   * `@OrgScoped`, and the request runs in the tenant context the request-scope
   * hook derived from `resolveAdminOrdersScope`. A scoped admin therefore gets
   * 404 `ORDER_NOT_FOUND` for an order outside their assignments — measured,
   * not assumed: `test/integration/orders/admin-write-scope.test.ts` drives
   * both routes with a `sales_representative` session holding `orders:write`.
   *
   * An explicit `allowedOrganizationIds.includes(order.organizationId)` here
   * would be unreachable — the filtered read never returns the row the compare
   * would reject — and Principle XI wants tenant isolation held structurally
   * rather than restated per route. **The guarantee does rest on the order
   * being loaded through a filtered EntityManager**, so a future transition
   * seam that reads through `getKnex()` or widens with `withSystemScope` would
   * take it away silently. That test is what makes such a change go red.
   */
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/status',
    {
      preHandler: requireAdmin('orders:write'),
      schema: { body: adminOrderStatusTransitionSchema },
    },
    async (request) => {
      const body = adminOrderStatusTransitionSchema.parse(request.body);
      const adminUserId = resolveAdminUserId(request);
      const order = await deps.orderTransitionService.apply(
        request.params.id,
        body.to,
        adminUserId ? { kind: 'admin', adminUserId } : { kind: 'system', source: 'checkout' },
        body.reason ?? null,
      );
      // Committed by now — see `replyAfterCommittedWrite`.
      return replyAfterCommittedWrite(
        order,
        () => serializeAdminOrder(emFactory(), order, deps.orderAmountDue, orderStockView),
        deps.log,
      );
    },
  );

  // --- Configurable lifecycle: status graph CRUD (feature 038 US1) -------
  app.get(
    '/api/v1/admin/orders/statuses',
    { preHandler: requireAdmin('orders:read') },
    async () => {
      const graph = await deps.orderStatusGraphService.listGraph();
      return {
        data: {
          statuses: graph.statuses.map((s) => ({
            code: s.code,
            name: s.name,
            defaultName: s.defaultName,
            isInitial: s.isInitial,
            isTerminal: s.isTerminal,
            isSystem: s.isSystem,
            weight: s.weight,
            color: s.color,
            inUseCount: s.inUseCount,
          })),
          transitions: graph.transitions.map((t) => ({
            fromStatusCode: t.fromStatusCode,
            toStatusCode: t.toStatusCode,
            isSystem: t.isSystem,
          })),
        },
      };
    },
  );

  app.post(
    '/api/v1/admin/orders/statuses',
    { preHandler: requireAdmin('orders:write'), schema: { body: createOrderStatusRequestSchema } },
    async (request, reply) => {
      const body = createOrderStatusRequestSchema.parse(request.body);
      await deps.orderStatusGraphService.createStatus(body);
      reply.code(201);
      return { data: { code: body.code } };
    },
  );

  app.patch<{ Params: { code: string } }>(
    '/api/v1/admin/orders/statuses/:code',
    { preHandler: requireAdmin('orders:write'), schema: { body: updateOrderStatusRequestSchema } },
    async (request) => {
      const body = updateOrderStatusRequestSchema.parse(request.body);
      await deps.orderStatusGraphService.updateStatus(request.params.code, body);
      return { data: { code: request.params.code } };
    },
  );

  app.delete<{ Params: { code: string } }>(
    '/api/v1/admin/orders/statuses/:code',
    { preHandler: requireAdmin('orders:write') },
    async (request) => {
      await deps.orderStatusGraphService.deleteStatus(request.params.code);
      return { data: { deleted: request.params.code } };
    },
  );

  app.put(
    '/api/v1/admin/orders/transitions',
    { preHandler: requireAdmin('orders:write'), schema: { body: setOrderTransitionsRequestSchema } },
    async (request) => {
      const body = setOrderTransitionsRequestSchema.parse(request.body);
      await deps.orderStatusGraphService.setTransitions(body);
      const graph = await deps.orderStatusGraphService.listGraph();
      return { data: { transitions: graph.transitions } };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/payment-status',
    {
      preHandler: requireAdmin('orders:write'),
      schema: { body: adminOrderPaymentStatusTransitionSchema },
    },
    async (request) => {
      const body = adminOrderPaymentStatusTransitionSchema.parse(request.body);
      const order = await orderService.transitionPaymentStatus(request.params.id, body.to);
      return replyAfterCommittedWrite(
        order,
        () => serializeAdminOrder(emFactory(), order, deps.orderAmountDue, orderStockView),
        deps.log,
      );
    },
  );

  // --- The refunded mark (issue #2904) ----------------------------------
  // Both for whoever may set the mark: the figures are what is read before it.
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/refund-mark',
    { preHandler: requireAdmin('orders:write') },
    async (request) => ({ data: await deps.orderRefundMarkService.figures(request.params.id) }),
  );

  app.delete<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/refund-mark',
    { preHandler: requireAdmin('orders:write') },
    async (request) => {
      const order = await deps.orderRefundMarkService.withdraw(request.params.id);
      return replyAfterCommittedWrite(order, () => serializeAdminOrder(emFactory(), order, deps.orderAmountDue, orderStockView), deps.log);
    },
  );

  // --- A returned overpayment (issue #3765) -----------------------------
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/overpayment-returns',
    { preHandler: requireAdmin('orders:write'), schema: { body: recordOverpaymentReturnRequestSchema } },
    async (request) => {
      const order = await loadScopedAdminOrder(request.params.id);
      await deps.orderOverpaymentReturns.record(order, recordOverpaymentReturnRequestSchema.parse(request.body));
      return replyAfterCommittedWrite(order, () => serializeAdminOrder(emFactory(), order, deps.orderAmountDue, orderStockView), deps.log);
    },
  );

  app.delete<{ Params: { id: string; returnId: string } }>(
    '/api/v1/admin/orders/:id/overpayment-returns/:returnId',
    { preHandler: requireAdmin('orders:write') },
    async (request) => {
      const order = await loadScopedAdminOrder(request.params.id);
      await deps.orderOverpaymentReturns.withdraw(order, request.params.returnId);
      return replyAfterCommittedWrite(order, () => serializeAdminOrder(emFactory(), order, deps.orderAmountDue, orderStockView), deps.log);
    },
  );

  // --- A payment beside the mark by hand, given back another way (issue #3952) ---
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/extra-payment-returns',
    { preHandler: requireAdmin('orders:write'), schema: { body: recordExtraPaymentReturnRequestSchema } },
    async (request) => {
      const order = await loadScopedAdminOrder(request.params.id);
      await deps.orderOverpaymentReturns.recordExtraPayment(order, recordExtraPaymentReturnRequestSchema.parse(request.body));
      return replyAfterCommittedWrite(order, () => serializeAdminOrder(emFactory(), order, deps.orderAmountDue, orderStockView), deps.log);
    },
  );

  app.delete<{ Params: { id: string; returnId: string } }>(
    '/api/v1/admin/orders/:id/extra-payment-returns/:returnId',
    { preHandler: requireAdmin('orders:write') },
    async (request) => {
      const order = await loadScopedAdminOrder(request.params.id);
      await deps.orderOverpaymentReturns.withdrawExtraPayment(order, request.params.returnId);
      return replyAfterCommittedWrite(order, () => serializeAdminOrder(emFactory(), order, deps.orderAmountDue, orderStockView), deps.log);
    },
  );

  // --- Order comments (feature 038 US5) ---------------------------------
  app.get<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/comments',
    { preHandler: requireAdmin('orders:read') },
    async (request) => {
      // The thread is reached through the order, so the order is what
      // authorizes it. Without this load the handler answers from
      // `order_comments` alone — no organization column and no filter of its
      // own, `@TransitivelyScoped` attaching none —
      // and hands a scoped admin the internal notes on an order the same
      // session cannot list. The write twin below has always been covered,
      // because `addByAdmin` loads the order to check it is non-terminal.
      await loadScopedAdminOrder(request.params.id);
      const comments = await deps.orderCommentService.listForAdmin(request.params.id);
      return { data: comments.map(serializeComment) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/comments',
    { preHandler: requireAdmin('orders:write'), schema: { body: adminAddOrderCommentRequestSchema } },
    async (request, reply) => {
      const body = adminAddOrderCommentRequestSchema.parse(request.body);
      const comment = await deps.orderCommentService.addByAdmin(
        request.params.id,
        resolveAdminUserId(request),
        body,
      );
      reply.code(201);
      return { data: serializeComment(comment) };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/v1/orders/:id/comments',
    { preHandler: requireCustomer },
    async (request) => {
      const ctx = resolveCustomerContext(request);
      await orderService.getById(request.params.id, ctx); // authorizes visibility (404 if out of scope)
      const comments = await deps.orderCommentService.listForCustomer(request.params.id);
      return { data: comments.map(serializeCommentForCustomer) };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/orders/:id/comments',
    { preHandler: requireCustomer, schema: { body: customerAddOrderCommentRequestSchema } },
    async (request, reply) => {
      const body = customerAddOrderCommentRequestSchema.parse(request.body);
      const ctx = resolveCustomerContext(request);
      await orderService.getById(request.params.id, ctx); // authorizes ownership
      const comment = await deps.orderCommentService.addByCustomer(
        request.params.id,
        ctx.customerAccountId,
        body,
      );
      reply.code(201);
      return { data: serializeCommentForCustomer(comment) };
    },
  );

  /**
   * `specs/170-organization-roles/` WP-16 (FR-030, FR-040) — the two buyer
   * actions that build something from a past order are judged by what they
   * build: the reorder replaces the active basket (`carts.create`), the clone
   * creates a quote request (`quote_requests.create`).
   *
   * The permission is judged **first**, after `requireCustomer` and before the
   * order is read, as every composite gate of WP-04, WP-06 and WP-14 judges
   * it: a member lacking the code is refused `403
   * ORGANIZATION_PERMISSION_REQUIRED` whichever order the id names — their
   * own, a colleague's or none — so the refusal says nothing of the order.
   * The order scope (FR-049, `orders.view_organization`) then answers a
   * holder exactly as before, `404 ORDER_NOT_FOUND` out of it. With
   * `quote_requests` off its code leaves every member's effective set
   * (FR-007), so the clone is refused by the guard, before the service's
   * `MODULE_DISABLED` — a `403`, as the owner confirmed on 2026-11-04. The
   * operator routes are untouched.
   */
  const reordersIntoCart = [
    requireCustomer,
    organizationPermissionPreHandler(deps.organizationPermissions, CARTS_CREATE),
  ];
  const clonesToQuoteRequest = [
    requireCustomer,
    organizationPermissionPreHandler(deps.organizationPermissions, QUOTE_REQUESTS_CREATE),
  ];

  // --- Reorder (feature 038 US6) ----------------------------------------
  app.post<{ Params: { id: string } }>(
    '/api/v1/orders/:id/reorder',
    { preHandler: reordersIntoCart },
    async (request) => {
      const ctx = resolveCustomerContext(request);
      // Issue #665 — the service resolves the order through the read scope and
      // answers 404 for one outside it.
      const result = await deps.orderReorderService.reorder(
        request.params.id,
        {
          customerAccountId: ctx.customerAccountId,
          organizationId: ctx.organizationId,
          // The basket of the storefront the buyer reorders on.
          salesChannelId: getResolvedChannel(request).id,
        },
        // Spec 202 — the buyer's own lines: no visibility category narrows them.
        { lineCheck: { kind: 'buyer' } },
      );
      return { data: result };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/reorder',
    { preHandler: requireAdmin('orders:write') },
    async (request) => {
      if (!isUuidShape(request.params.id)) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      const order = await emFactory().findOne(Order, { id: request.params.id });
      if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      const result = await deps.orderReorderService.reorder(
        request.params.id,
        {
          customerAccountId: order.placedByCustomerAccountId,
          organizationId: order.organizationId,
          // An operator's request is on no storefront: the basket seeded is the
          // one of the store the order was placed on, which is where the
          // customer the e-mail invites back will find it.
          salesChannelId: order.salesChannelId,
        },
        // Spec 202 (FR-039) — the operator's lines are checked against their visibility category.
        { notifyCustomer: true, lineCheck: { kind: 'admin', adminUserId: operatorAdminUserIdOf(request) } },
      );
      return { data: { cartId: result.cartId, unavailableItems: result.unavailableItems } };
    },
  );

  // --- Clone to quote request (feature 038 US7) -------------------------
  app.post<{ Params: { id: string } }>(
    '/api/v1/admin/orders/:id/clone-to-quote',
    { preHandler: requireAdmin('orders:write') },
    async (request) => {
      if (!isUuidShape(request.params.id)) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      const order = await emFactory().findOne(Order, { id: request.params.id });
      if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      // Feature 155 (FR-012, threat F10) — the actor is this route's literal.
      const result = await deps.orderCloneToQuoteService.clone(
        request.params.id,
        { customerAccountId: order.placedByCustomerAccountId, organizationId: order.organizationId },
        { actor: 'operator', lineCheck: { kind: 'admin', adminUserId: operatorAdminUserIdOf(request) } },
      );
      return { data: result };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/orders/:id/clone-to-quote',
    { preHandler: clonesToQuoteRequest },
    async (request) => {
      const ctx = resolveCustomerContext(request);
      // Issue #665 — the service resolves the order through the read scope and
      // answers 404 for one outside it.
      // Feature 155 — the buyer's clone: no actor, so a minimum refuses it (US4 #5a).
      // Feature 163 — its lines are judged at the request's channel and scope language.
      // Issue #1011 — the channel language the whole `Accept-Language` asks for
      // (`requestScopeLanguage`, as the catalogue resolves it since #397): the tags in
      // descending `q`, each matched against the channel's languages (exactly, then by base
      // language), else the channel's default. It used to be the header's first tag alone.
      // A content language, so not `request.responseLanguage()`, which words the messages.
      const header = request.headers['accept-language'];
      const languageTag =
        header === undefined || header.length === 0
          ? undefined
          : requestScopeLanguage(getResolvedChannel(request), header);
      const result = await deps.orderCloneToQuoteService.clone(
        request.params.id,
        { customerAccountId: ctx.customerAccountId, organizationId: ctx.organizationId },
        {
          // Spec 202 — the buyer's own lines: no visibility category narrows them.
          lineCheck: { kind: 'buyer' },
          language: await request.responseLanguage(),
          ...(languageTag ? { languageTag } : {}),
          salesChannelId: getResolvedChannel(request).id,
        },
      );
      return { data: result };
    },
  );
}

/**
 * A comment as the customer reads it. `authorAdminUserId` is left out — an
 * administrator's identifier is the admin surface's to answer; a comment whose
 * `authorCustomerAccountId` is `null` was written by staff, which is all a
 * customer needs to know of it.
 */
function serializeCommentForCustomer(c: OrderComment): OrderCommentView {
  // Feature 162 — a system note is never listed to the buyer, and the member
  // is the admin surface's.
  const { authorAdminUserId: _adminId, systemNote: _note, ...serialized } = serializeComment(c);
  return serialized;
}


/**
 * The admin order response: the order, plus the follow-ups it still owes
 * (`specs/142-order-transition-atomicity/`, D10, FR-019).
 *
 * `pendingEffects` is carried **only when something is outstanding** — a stock
 * or credit release that has not completed, because it failed and is being
 * retried or because the module that owns it is switched off. An order that
 * owes nothing carries no field at all. `stockOnCancel` likewise, only for a sent order whose
 * cancellation gives nothing back to the stock (issue #3841).
 *
 * A function of its own rather than a flag on the buyer's serialiser, so that the
 * buyer-facing reads cannot acquire the field by passing an argument: a
 * release the platform is still retrying is an operator's concern and changes
 * nothing a buyer can do.
 */
async function serializeAdminOrder(
  em: EntityManager,
  order: Order,
  amountDue: Pick<OrderAmountDueService, 'of' | 'secondPayment' | 'unmatchedPayments'>,
  stock: OrderStockView = DEFAULT_ORDER_STOCK_VIEW,
): Promise<OrderResponse> {
  const inventoryPresent = stock.inventoryPresent();
  // Issue #3757 — what settled returns left to pay.
  const due = await amountDue.of(order);
  const secondPayment = await amountDue.secondPayment(order);
  const unmatchedPayments = await amountDue.unmatchedPayments(order);
  const outstanding = await em.find(
    OrderTransitionEffect,
    { orderId: order.id, completedAt: null },
    { orderBy: { effect: 'asc', createdAt: 'asc' } },
  );
  // Issue #3841 — what the cancel dialog of a sent order lists to add back by hand.
  const stockOnCancel = await stockOnCancelOf(em, order, stock.settings, inventoryPresent);
  const pendingEffects: OrderPendingEffect[] = shownPendingEffects(outstanding, { inventoryPresent }).map((row) => ({
    effect: row.effect,
    blockedOn: row.blockedOn ?? null,
    attempts: row.attempts,
    lastAttemptAt: row.lastAttemptAt ? row.lastAttemptAt.toISOString() : null,
  }));
  return {
    ...(await serializeOrderForAdmin(em, order)),
    ...(due ? { amountDue: due } : {}),
    ...(secondPayment ? { secondPayment } : {}),
    ...(unmatchedPayments.length > 0 ? { unmatchedPayments } : {}),
    ...(pendingEffects.length > 0 ? { pendingEffects } : {}),
    ...(stockOnCancel ? { stockOnCancel } : {}),
  };
}
