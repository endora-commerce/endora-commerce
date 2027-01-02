import { randomUUID } from 'crypto';
import type { EntityManager } from '@mikro-orm/postgresql';
import {
  ERROR_CODES,
  ORDER_STATUS_INITIAL,
  accountMessageLanguage,
  compareDecimals,
  lineAmountHalfUp,
  mayOrderBelowZero,
  moneySum,
  orderAwaitsTransfer,
  organizationCompanyTaxId,
  resolveScopeLanguage,
  sameTaxId,
  taxIdProblem,
  roundHalfUp,
  type CartSnapshot,
  type CustomFieldCarryPort,
  type CartWithItems,
  type FulfilmentStrategy,
  type InventoryFulfilmentPlanningPort,
  type InventoryStockReadPort,
  type NextAction,
  type OrderCreatedEventPayload,
  type OrderPaymentStatusChangedEventV1,
  type OrderPlaceOrigin,
  type OrderTransferDetails,
  type OrderTransferDetailsPort,
  type WithdrawalFunctionReadPort,
  type OriginReference,
  type PlaceOrderRequest,
  type PromotionApplication,
  type PromotionApplyPort,
  type StartPaymentResult,
  type AddressRecord,
  type RelatedPayerPolicyPort,
  type UsablePayer,
  isUuidShape,
  pickMethodName,
  taxRatesByProductType,
  type CartRecord,
  type CreditAvailabilityReadPort,
} from '@endora-commerce/contracts';
import type { EventBase, EventBus } from '@endora-commerce/platform/events';
import { HttpError } from '@endora-commerce/platform/http';
import {
  effectiveState,
  ModuleDisabledError,
  rethrowIfModuleDisabled,
} from '@endora-commerce/platform/kernel';
import type { BusinessIdGenerator } from './business-id-generator.js';
import {
  orderEmailNotSent,
  sendOrderTransactionalEmail,
  type OrderEmailResult,
} from './transactional-email-helper.js';
import { orderEmailLanguage } from './order-email-language.js';

import type { AuditPort, PlatformLogger } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { withCallerOptions, type CallerOptions } from '../commands/caller-options.js';
import { announcePaymentStatusChange } from './payment-status-announcement.js';
import { makeOrderPaymentStatusTransitionCommand } from '../commands/order-payment-status-transition.command.js';
import { getTenantContext, withSystemScope } from '@endora-commerce/platform/tenancy';
import { NoSystemDefaultChannel } from '@endora-commerce/platform/kernel';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { Order } from '../entities/order.entity.js';
import { OrderItem } from '../entities/order-item.entity.js';
import { OrderItemGroup } from '../entities/order-item-group.entity.js';
import { OrderAppliedPromotion } from '../entities/order-applied-promotion.entity.js';
import { emitOrderStatusAfter } from '../events/order-status-events.js';
import { ORDER_STATUS_COMPLETED, type OrderStatusGraph } from '../domain/order-status-graph.js';
import { buildCarrySkipNote } from '../order-carry-note.js';
/**
 * The two em-carrying interfaces their owners write (D-94.5).
 *
 * Both name a MikroORM `EntityManager`, so neither can live in
 * `@endora-commerce/contracts` (FR-034) — and both are held co-transactional by a foreign
 * key into `orders` (`promotion_usages_order_fk`,
 * `credit_limit_reservations_order_fk`). `orders` declared both itself until
 * D-94.5, which meant `lazyPort<T>`'s unchecked cast had nothing to check the
 * provider against. Each file states its own constraint.
 *
 * **Both now arrive the same way, and that spelling is the whole point of
 * D-171.** Each owner is a package, so its interface arrives on a subpath the
 * owner declared, the layout contract enumerates (R8) and
 * `module-package-ports-surface.test.ts` polices — contract surface, not a reach
 * into a private tree, and `check:module-boundary` counts neither. Both
 * `permanent: true` ledger entries retired with the packaging, and nothing about
 * either seam moved: the reservation and the redemption still run on placement's
 * own `EntityManager`, both foreign keys are untouched, and this module still
 * acknowledges the two container names rather than declaring the dependency
 * back — which would close a cycle.
 */
/**
 * The four neighbours whose rows placement opens through an
 * `EntityManager`-taking port rather than through their entity class (feature
 * 080, T048; D-169).
 *
 * Every interface is declared by its **owner**, in that owner's `ports/`
 * directory, for the reason the `credit_limits` / `promotions` block above
 * gives: `lazyPort<T>` is an unchecked cast, so a `T` this module wrote would
 * verify that this module is self-consistent and never that the provider still
 * satisfies it. None can live in `@endora-commerce/contracts` — each names a
 * MikroORM `EntityManager`, and FR-034 keeps that package free of them because
 * `admin` and `storefront` both compile it.
 *
 * `inventory`'s and `payments`' are relative specifiers and both are still
 * counted by `check:module-boundary`: D-171 exempts a **subpath**, and only a
 * package has one. The conversion and the retirement are two merge requests,
 * and for those two this is the first; `carts` and `invoices` have since been
 * packaged, which is why theirs arrive by a name their owner declared.
 *
 * They differ on one axis and it decides how each is reached below, and the axis
 * is **not** whether the owner can be switched off — it is whether this module
 * has a fallback for the absence. `carts` is non-deactivatable, so its port is
 * an ordinary field and its absence is not a state. `invoices` and `inventory`
 * are switchable and this module *does* have a fallback for each, so each
 * accessor answers `null` when an operator has switched that module off —
 * placement opens no proforma, and reserves no stock, which is what the
 * `degrades-without` entries in this module's manifest promise.
 *
 * **`payments` is switchable and is an ordinary field even so** (D-179). There
 * is no order without a record of what is owed, so there is no degrade to write:
 * the port is resolved and called, and an absent owner refuses the placement
 * through the gate on its own registration. That is the `refuses-without`
 * entry in this module's manifest, and it is narrower than what an operator
 * really loses — `payments` contributes every built-in payment adapter, so with
 * it off checkout offers nothing to pay with and the shop takes no orders at
 * all, well before placement reaches this seam. The one path that *does* reach
 * it is a method whose adapter no module ever registered, which
 * `assertPaymentMethodUsable` deliberately tolerates; that placement used to
 * write a row into a switched-off module's own table.
 *
 * **`inventory`'s was the worst-spelled of the family**: `orders` held
 * `StockLevel` and `StockAllocation` statically for the reservation *and*
 * through an `await import()` inside `releaseAllocations` for the release,
 * while the comment above the static pair asserted that D-94.4 had removed the
 * dynamic one. It had not. Both are gone; what crosses now is
 * `PlacementStockSnapshot`, published records rather than the managed rows this
 * module could have moved any column of.
 */
import type { CartLinePriceDrift, CartPlacementApplyPort, CartUnusableCoupon } from '@endora-commerce/mod-carts/ports';
import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
import { releaseOrderAllocations } from './order-allocation-release.js';
import type { OrderTransitionEffectService } from './order-transition-effect-service.js';
import { judgeQuoteRequestSource } from '../domain/quote-request-source.js';
import {
  adminLayout,
  basketLayout,
  carryQuoteGrouping,
  type OrderLineGroupingInput,
} from '../domain/quote-line-groups.js';
import { namesQuotePayer, quotePayerOf, quotePayerRefusalFor, type QuotePayer } from '../domain/quote-payer.js';
import { quoteSourceHonoursExemptions } from '../domain/quote-source-exemption.js';
import {
  judgeQuoteCommitments,
  quotesReliedOn,
  type QuoteCommitmentLine,
  type QuoteCommitmentQuote,
} from '../domain/quote-commitment.js';
import {
  assertBasketMeetsMinimums,
  belowMinimumLinesOf,
  evaluateBasketMinimums,
  readBasketCatalogue,
  availableOnly,
  quoteBoundProductIds,
} from './placement-minimums.js';
import { refuseLinesWithoutVariant } from './placement-variants.js';
import { variantSnapshots } from './order-line-variants.js';
import { returnableAtPurchase } from './returnable-at-purchase.js';
import { discountedDelivery, orderAmountRows, orderSummaryNumbers, orderTotalsMoney } from './order-money.js';
import { apiKeyPlacementAuditState, placeAuditState, placeOnBehalfAuditState } from './order-audit-state.js';
import { makeOrderPlaceCommand, orderPlaceOrigin } from '../commands/order-place.command.js';
import type { PaymentPlacementApplyPort } from '../../ports/index.js';
import type { CreditLimitPort } from '@endora-commerce/mod-credit-limits/ports';
import type { PromotionUsageFinalizer } from '@endora-commerce/mod-promotions/ports';
/**
 * Re-exported so `plugin.ts` names its own module for the same six types.
 * One seam, one ledger entry each: a second import specifier in the plugin
 * would be a second crossing of a boundary that has exactly one reason to be
 * crossed, and the reason is stated above and in each owner's file.
 */
export type {
  CartPlacementApplyPort,
  CreditLimitPort,
  InventoryReservationApplyPort,
  PaymentPlacementApplyPort,
  PromotionUsageFinalizer,
};
import type { OrderAccessService } from './order-access-service.js';
import { assertMethodsOfferedInChannel } from './method-channel-gate.js';
import type {
  AddressReadPort,
  CartReadPort,
  CatalogProductAvailabilityPort,
  CartApprovalStatus,
  CatalogProductReadPort,
  CustomerAccountReadPort,
  DeliveryMethodReadPort,
  DeliveryMethodRecord,
  EmailMailerPort,
  OrderStatusActor,
  OrganizationDetailsPort,
  OrganizationRecord,
  OrganizationRestrictionPort,
  PaymentAdapterRegistryPort,
  PaymentMethodReadPort,
  PaymentMethodRecord,
  OrderPreviewTotalResponse,
  QuoteCommitmentRefusal,
  QuotePayerRefusal,
  QuoteRequestLineRecord,
  ProductDisplayModePort,
  QuoteRequestReadPort,
  QuoteRequestRecord,
  ShippingAdapterRegistryPort,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import {
  buildOrderConfirmationEmail,
  ORDER_CONFIRMATION_PROSE_EN,
  resolveOrderConfirmationProse,
  resolveOrderTotalsLabels,
  buildOrderConfirmationVariables,
  type OrderConfirmationRenderers,
} from '../email-templates/order-confirmation.js';
import {
  noCarrierShippingLineRenderer,
  noGatewayPaymentLineRenderer,
} from '../email-templates/adapter-line-baselines.js';
import {
  assertMethodsAllowedForOrganization,
  type OrganizationMethodChoice,
} from './organization-method-allow-list-gate.js';
import { loadArrangedOrderLines } from './order-line-order.js';
import type { OrdersTranslate, OrdersTranslatePlural } from '../orders-prose.js';
import {
  orderLinesLeftOut,
  resolveOrderMoreLines,
  type OrderMoreLines,
} from '../email-templates/order-more-lines.js';


export interface OrderEvents extends Record<string, EventBase> {
  'order.created.v1': EventBase & OrderCreatedEventPayload;
  'order.status_changed.v1': EventBase & {
    orderId: string;
    // Feature 062 — additive: tenant key for org-scoped webhook delivery
    // (Principle XI), plus channel + human-readable order number.
    organizationId: string;
    salesChannelId: string;
    from: string;
    to: string;
    businessId?: string | null;
  };
  /**
   * An order moved to `cancelled`, announced after the cancelling write
   * committed, whichever path made it (issue #242). In-process only: outbound
   * webhooks deliver a cancellation as `order.status_changed.v1`.
   */
  'order.cancelled.v1': EventBase & {
    orderId: string;
    organizationId: string;
    salesChannelId: string;
    /** The status the order was cancelled from. */
    from: string;
    actor: OrderStatusActor;
    reason: string | null;
    businessId?: string | null;
  };
  /**
   * An operator's whole-order payment-status change committed and moved the
   * status (`specs/215-product-reviews/` §1d). Emitted by
   * {@link OrderService.transitionPaymentStatus} after the Command returned;
   * in-process only.
   */
  'order.payment_status_changed.v1': OrderPaymentStatusChangedEventV1;
  // Feature 045 (T092) — fired post-commit per finalized promotion redemption.
  'promotion.used.v1': EventBase & {
    orderId: string;
    promotionId: string;
    couponId: string | null;
    amount: number;
  };
}
export type OrderEventBus = EventBus<OrderEvents>;

/**
 * Composed without a tax authority (issue #124).
 *
 * Not an `HttpError`: a module an operator switched off answers with the 503
 * `MODULE_DISABLED` envelope at the port gate, long before this. Reaching here
 * means the service was constructed with no `resolveTaxRate` at all — a wiring
 * mistake in a composition root or a test rig, which used to be papered over
 * with a flat 23% and shipped as a real order total.
 */
export class MissingTaxAuthorityError extends Error {
  constructor() {
    super(
      'OrderService was composed without `resolveTaxRate`, so this order has no tax authority. ' +
        'Wire the `taxes` port through `OrdersModuleOptions.resolveTaxRate`; there is no default rate.',
    );
    this.name = 'MissingTaxAuthorityError';
  }
}

function creditNotGranted(): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.CREDIT_LIMIT_NOT_GRANTED,
    'Organization has no credit limit; pick a different payment method.',
  );
}

function creditCurrencyMismatch(): HttpError {
  return new HttpError(
    422,
    ERROR_CODES.CURRENCY_MISMATCH,
    'Order currency does not match the credit limit currency.',
  );
}

export interface CustomerContext {
  customerAccountId: string;
  organizationId: string;
  /**
   * When the request is from an Admin User impersonating this Customer,
   * carry the Admin's id here so OrderService can stamp it onto the Order
   * (FR-042 / R-12) and emit an audit entry.
   */
  impersonatorAdminUserId?: string | null;
  /**
   * The customer's organization role, when the request's actor carries it
   * (`specs/170-organization-roles/` R-15). Placement hands it to `carts`' approval
   * rule for the customer's own basket, so the rule reads no account (FR-080).
   * Absent — an administrator's or an API client's placement — the rule reads it.
   */
  organizationRoleId?: string | null;
}

/**
 * OrderService (T143). Transactional placeOrder:
 *   1. Cart must be non-empty → else 409 CART_EMPTY.
 *   2. Organization must be active → else 423 ORGANIZATION_SUSPENDED.
 *   3. Addresses must belong to the org → else 403 ADDRESS_NOT_OWNED.
 *   4. Delivery + payment methods must be on the Organization's allow-lists
 *      (when it has any) and active.
 *   5. Reserve each line through `inventoryReservationApplyPort`, which takes
 *      this transaction's SELECT … FOR UPDATE lock — if (on_hand - reserved) <
 *      quantity, raise 409 STOCK_UNAVAILABLE.
 *   6. Persist Order + OrderItems + Payment row.
 *   7. Generate a proforma Invoice row (status='pending'). For US2 we
 *      synthesize a tiny %PDF bytes blob inline so GET /orders/:id/invoice
 *      returns something real — Meilisearch and real templating come later.
 *   8. Clear the cart.
 *   9. Emit order.created.v1.
 */
/**
 * The neighbouring modules' published surfaces `placeOrder` and the preview
 * read (feature 075, Phase C).
 *
 * A group rather than seven constructor parameters, because they arrive
 * together from `backend.ts` and are never wired one at a time.
 */
export interface OrderServiceNeighbourPorts {
  readonly organizationDetails: OrganizationDetailsPort;
  /**
   * `organizations` — the Organization's delivery- and payment-method
   * allow-lists, which placement and the total preview refuse against
   * (`organization-method-allow-list-gate.ts`). Not an accessor: `organizations`
   * is a binding dependency, so an absent owner refuses the placement at the
   * port instead of reading as "no restriction".
   */
  readonly organizationRestriction: OrganizationRestrictionPort;
  /**
   * `specs/182-related-payers/` — `related_payers`' policy port, read only for a
   * placement or preview that names a payer. `refuses-without` in the manifest: with
   * the owner off the call answers `503 MODULE_DISABLED` and such an order is not
   * placed; every other order never reaches it. Optional for a hand-built rig that
   * places no order with a payer; absent, a payer is refused the same way.
   */
  readonly relatedPayerPolicy?: RelatedPayerPolicyPort;
  readonly customerAccountRead: CustomerAccountReadPort;
  readonly addressRead: AddressReadPort;
  readonly catalogProductRead: CatalogProductReadPort;
  /**
   * Feature 163 (FR-006) — `catalog`'s availability answer, asked again at
   * placement: a line whose product is no longer available at the order's
   * (channel, language) to its Organization refuses the placement with the
   * unknown-id 404, as a line whose product is gone does.
   */
  readonly catalogProductAvailability: Pick<
    CatalogProductAvailabilityPort,
    'filterAvailable' | 'effectiveOrderRules' | 'effectiveTexts'
    | 'effectivePackagingUnitNames'
  >;
  /** `null` ⇒ `payment_methods` is not effectively present. */
  readonly paymentMethodRead: () => PaymentMethodReadPort | null;
  /** `null` ⇒ `delivery_methods` is not effectively present. */
  readonly deliveryMethodRead: () => DeliveryMethodReadPort | null;
  /**
   * The three `inventory` ports placement reserves through — `null` when that
   * module is not effectively present (D-94.4, issue #188; feature 080, T048).
   *
   * One accessor for all three, because there is one presence question and one
   * answer to it: with `inventory` off the reservation block is skipped whole,
   * and an order is placed without reserving stock — which is exactly what
   * this module's `degrades-without` entries for it declare. Separate accessors
   * would have let part of the block run.
   *
   * `reservationApply` is the one that takes this transaction's own
   * `EntityManager`; the other two do not, and the difference is which
   * transaction each runs in rather than a shape anybody chose.
   */
  readonly inventory: () => {
    readonly stockRead: InventoryStockReadPort;
    readonly planning: InventoryFulfilmentPlanningPort;
    readonly reservationApply: InventoryReservationApplyPort;
  } | null;
  /**
   * The basket half of placement, on this transaction's own `EntityManager`
   * (feature 080, T048). Not an accessor: `carts` is non-deactivatable, so
   * there is no absent state to answer for, and a placement that cannot see the
   * basket has nothing to place.
   */
  readonly cartPlacementApply: CartPlacementApplyPort;
  /**
   * The customer's active basket, read **outside** any transaction, for the
   * total preview. A different port from the one above on purpose: this one
   * takes no `EntityManager`, because a read handed one is a write seam
   * re-opened to serve a read (D-169).
   */
  readonly cartRead: CartReadPort;
  /** `invoices`' transfer details for the confirmation e-mail; `null` while that module is off. */
  readonly orderTransferDetails: () => OrderTransferDetailsPort | null;
  /** `returns`' withdrawal form, for the confirmation e-mail; `null` while that module is off. */
  readonly withdrawalFunction: () => WithdrawalFunctionReadPort | null;
  /**
   * The Quote Request a basket says it was seeded from, read back before the
   * order is stamped with it — `null` when `quote_requests` is not effectively
   * present (`specs/143-crm-sales-opportunities/`, FR-100, FR-103).
   *
   * An accessor for the reason `invoicePlacementApply` above is one: the quote
   * desk is the operator's to switch off and this module is not, so the edge is
   * `degrades-without` and placement asks before it calls. With the module off
   * the order is placed exactly as before and names no request — nothing can
   * vouch for the claim, and an unvouched id is not written.
   */
  readonly quoteRequestRead: () => QuoteRequestReadPort | null;
  /**
   * `custom_fields`' carry port (`specs/162-custom-fields-value-carry/`,
   * research R-7): which of the vouched Quote Request's custom-field values the
   * new Order receives. Resolved per call; `custom_fields` is not
   * deactivatable, so there is no absent state to ask about and no `catch`.
   */
  readonly customFieldCarry: () => CustomFieldCarryPort;
  /**
   * The payment row placement opens — this transaction's own `EntityManager`,
   * and no accessor (feature 080, T048; D-179).
   *
   * A field rather than an accessor even though `payments` **is** switchable,
   * because the axis is a fallback rather than a lock: there is no order without
   * a record of what is owed, so an absent owner has to refuse the placement and
   * the gate on the owner's own registration is what does it. This module
   * declares the edge `refuses-without` and wraps no call to it in a `catch`.
   */
  readonly paymentPlacementApply: PaymentPlacementApplyPort;
}

/**
 * What placement (and the checkout preview) concluded about the quote request a
 * basket claims (feature 155, research R19): the source the order may name,
 * the request as read, and whether its quote-seeded lines keep their exemption.
 */
interface QuoteRequestSourceAssessment {
  sourceQuoteRequestId: string | null;
  quoteRequest: QuoteRequestRecord | null;
  honoursExemptions: boolean;
  /**
   * Feature 159 (research R-16) — the request's lines as the judgement read
   * them, in the quote's display order; the carry-over of its grouping reads
   * these rather than asking the port a second time. Empty when nothing was read.
   */
  quoteRequestLines: readonly QuoteRequestLineRecord[];
}

/**
 * A basket line's stock identity: product and variant (issue #2898). Lower
 * case, the spelling PostgreSQL answers a `uuid` in and `inventory` matches by.
 */
const stockLineKey = (productId: string, variantId: string | null): string =>
  `${productId}|${variantId ?? ''}`.toLowerCase();
/** A line's stock row in one warehouse, as `lockStockForPlacement` answers it. */
const stockLevelKey = (productId: string, variantId: string | null, warehouseId: string): string =>
  `${stockLineKey(productId, variantId)}|${warehouseId.toLowerCase()}`;

/**
 * `specs/219-quote-base-document/` (research R-06) — the quotes a placement locks: the basket's mark
 * and every quote a line relies on ({@link quotesReliedOn}), each once, in id order. Empty for an
 * ordinary basket.
 */
export function quoteIdsToLock(
  cart: { sourceQuoteRequestId: string | null },
  items: ReadonlyArray<QuoteCommitmentLine>,
): string[] {
  const ids = new Set(quotesReliedOn(cart, items).quoteRequestIds);
  if (cart.sourceQuoteRequestId) ids.add(cart.sourceQuoteRequestId);
  return [...ids].sort();
}

/**
 * The one lock helper placement and `lockForSupersession` share: a transaction-scoped advisory lock
 * per quote, under the key placement has always used, taken one by one in the order given (callers
 * pass the sorted set). Held to the end of `tx`'s transaction.
 */
export async function lockQuoteSources(tx: EntityManager, quoteRequestIds: readonly string[]): Promise<void> {
  for (const id of quoteRequestIds) {
    await tx.execute('select pg_advisory_xact_lock(hashtextextended(?, 0))', [`orders.source_quote_request_id:${id}`]);
  }
}

/**
 * Issue #167 — the refusal of a basket priced at a quote that no longer binds:
 * `410 QUOTE_VALIDITY_ENDED`, the code `convert-to-order` answers for the same
 * deadline, with the reason in `details.code` — the envelope's refusal token,
 * which selects the buyer's sentence in `quote_requests`' bundle and which a
 * client can branch on.
 */
function quoteCommitmentEnded(reason: QuoteCommitmentRefusal): HttpError {
  return new HttpError(
    410,
    ERROR_CODES.QUOTE_VALIDITY_ENDED,
    reason === 'lapsed'
      ? 'The quote these prices were agreed on has expired; ask for a new quote before ordering.'
      : reason === 'withdrawn'
        ? 'The quote these prices were agreed on is no longer in force; ask for a new quote before ordering.'
        : reason === 'superseded'
          ? 'The quote these prices were agreed on was replaced by a newer one; order from the newer quote.'
          : 'Prices agreed on a quote cannot be confirmed at the moment; remove the quoted items to order at current prices.',
    { code: reason },
  );
}

/**
 * Issue #648 — the refusal of a basket that awaits its Organization's approval,
 * with a token per approval state, so the buyer is told what to do next.
 */
function cartApprovalRequired(
  cart: { id: string; approvalStatus: CartApprovalStatus },
  couponDropped = false,
): HttpError {
  const token = couponDropped
    ? 'cart_approval_coupon_dropped'
    : cart.approvalStatus === 'pending'
      ? 'cart_approval_pending'
      : cart.approvalStatus === 'rejected_by_org_admin'
        ? 'cart_approval_rejected'
        : 'cart_approval_not_submitted';
  return new HttpError(
    409,
    ERROR_CODES.ORDER_CART_APPROVAL_REQUIRED,
    'This basket must be approved by your organization before the order can be placed.',
    { code: token, cartId: cart.id, approvalStatus: cart.approvalStatus },
  );
}

/** Issue #3638 — the coupon on the buyer's basket no longer counts. It is off the basket when this is answered. */
function couponRemoved(
  cartId: string,
  coupon: CartUnusableCoupon,
  now: { total: string; currency: string },
): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.ORDER_COUPON_REMOVED,
    `The coupon ${coupon.code} no longer applies and was removed, so the order was not placed. It now costs ${now.total} ${now.currency}.`,
    { couponCode: coupon.code, reason: coupon.reason, ...now, cartId },
  );
}

/** Issue #3654 — nobody is charged more than they were shown. Without `shown` nothing is compared. */
function assertTotalAsShown(
  shown: PlaceOrderRequest['expectedTotal'],
  now: { total: string; currency: string },
  cartId: string,
): void {
  if (!shown || (shown.currency === now.currency && compareDecimals(now.total, shown.amount) <= 0)) return;
  throw new HttpError(
    409,
    ERROR_CODES.ORDER_TOTAL_INCREASED,
    `The order now costs ${now.total} ${now.currency}, more than the ${shown.amount} ${shown.currency} shown, so it was not placed.`,
    { expectedTotal: shown.amount, expectedCurrency: shown.currency, ...now, cartId },
  );
}

/**
 * Issue #3375 — a basket of an Organization the buyer has left is ordered by
 * nobody. The buyer was moved while the checkout was open: the next cart read
 * closes that basket and opens one of the current Organization, so the refusal
 * sends them back to the cart. A basket with no Organization recorded is the
 * customer account's own.
 */
function assertCartOfOrganization(
  cart: Pick<CartRecord, 'id' | 'organizationId'>,
  organizationId: string | null | undefined,
): void {
  if (!cart.organizationId || !organizationId || cart.organizationId === organizationId) return;
  throw new HttpError(
    409,
    ERROR_CODES.VERSION_CONFLICT,
    'Your organization changed while you were ordering. Review your cart and place the order again.',
    { code: 'cart_organization_changed', cartId: cart.id },
  );
}

/**
 * Issue #759 — the company data an order's billing snapshot carries. What the
 * buyer typed wins; otherwise a company Organization contributes its legal (or
 * display) name and tax id. A personal (B2C) Organization contributes nothing:
 * it has no tax id (`specs/177-tax-id-scope/`; an internal 32-hex placeholder
 * before) and its name is the person's, so the order is billed to the person. An absent key, not an empty string, is
 * what every renderer (invoice, PDF, e-mail, admin) reads as "no company".
 */
/** `specs/182-related-payers/` — a payer vouched for by the policy port. */
interface VouchedPayer {
  readonly usable: UsablePayer;
  readonly organization: OrganizationRecord;
  /** `null` only for a preview that named no billing address. */
  readonly billing: AddressRecord | null;
}

/**
 * Issue #3976 — a placement's payment method with the statuses a new order takes from it,
 * read before the placement Command runs; `error` is a read that failed, raised in the write.
 */
type PaymentMethodForPlacement =
  | { readonly method: null }
  | {
      readonly method: PaymentMethodRecord;
      readonly pending: Order['status'];
      /** Where an order with nothing to pay stands; `undefined` when the lifecycle has no way there. */
      readonly settled: Order['status'] | undefined;
    }
  | { readonly error: unknown };

export function billingCompanyData(
  org: Pick<OrganizationRecord, 'isPersonal' | 'legalName' | 'name' | 'taxId'>,
  req: Pick<PlaceOrderRequest, 'billingCompanyName' | 'billingTaxId'>,
  /**
   * `specs/182-related-payers/` (FR-061, FR-067) — the payer of the order, when one is
   * named: its company name and tax id are the billing snapshot's, read-only. The
   * override is never consulted (the request schema refuses the pair, FR-062).
   */
  payer?: { readonly name: string; readonly taxId: string } | null,
): { companyName?: string; taxId?: string } {
  if (payer) {
    return {
      ...(payer.name ? { companyName: payer.name } : {}),
      ...(payer.taxId ? { taxId: payer.taxId } : {}),
    };
  }
  const companyName =
    req.billingCompanyName?.trim() || (org.isPersonal ? '' : org.legalName || org.name);
  const taxId = req.billingTaxId?.trim() || organizationCompanyTaxId(org);
  return {
    ...(companyName ? { companyName } : {}),
    ...(taxId ? { taxId } : {}),
  };
}

/**
 * Issue #3292 — `422 ORDER_BILLING_TAX_ID_INVALID` when the buyer typed a Polish tax id at checkout
 * whose check digit does not match (`taxIdProblem`, the rule the checkout form runs too), before
 * anything is written. Never checked: an empty field (the Organization's default applies), the
 * Organization's stored id re-sent as that default however it is written, and the id of a named
 * payer, which is the payer's stored one. The country is the billing address's.
 */
export function assertBillingTaxId(
  org: Pick<OrganizationRecord, 'isPersonal' | 'taxId'>,
  req: Pick<PlaceOrderRequest, 'billingTaxId'>,
  payerNamed: boolean,
  billingCountry: string,
): void {
  if (payerNamed) return;
  const typed = req.billingTaxId?.trim();
  if (!typed) return;
  if (sameTaxId(organizationCompanyTaxId(org) ?? null, typed)) return;
  const problem = taxIdProblem({ taxId: typed, country: billingCountry });
  if (problem === null) return;
  throw new HttpError(422, ERROR_CODES.ORDER_BILLING_TAX_ID_INVALID, 'Check the tax ID: the last digit does not match.', {
    field: 'billingTaxId',
    problem,
  });
}

/** A basket with no claim, or a claim nothing can vouch for: no source, no exemption. */
const NO_QUOTE_REQUEST_SOURCE: QuoteRequestSourceAssessment = Object.freeze({
  sourceQuoteRequestId: null,
  quoteRequest: null,
  honoursExemptions: false,
  quoteRequestLines: [],
});

/** `details.code` of a `STOCK_UNAVAILABLE` refusal; keys its own sentence in `inventory`'s bundle. */
const NO_WAREHOUSE_FOR_ORGANIZATION = 'no_warehouse_for_organization';

export class OrderService {
  /**
   * The buyer's order read scope. `null` for a service built without one — a
   * placement-only rig — whose scoped reads then refuse rather than guess
   * (`specs/170-organization-roles/` WP-07: the rule needs
   * `organizationPermissionPort`, which the neighbour group does not carry).
   */
  private readonly accessService: OrderAccessService | null;

  /**
   * The two method modules' registries, held as **accessors** rather than as
   * values (D-228). (A third, `payment_methods`' order-status registry, went with
   * issue #3976: the status a method names is judged against this module's own
   * graph, {@link statusGraph}.)
   *
   * Both are plain container registrations another module owns, and this
   * module declares each `degrades-without`. Holding the resolved value meant
   * two things at once: the container was asked while `orders`' plugin was
   * being registered, so an owner the composition never installed threw before
   * a request existed; and the answer was then frozen, so an operator
   * switching `payment_methods` or `delivery_methods` off left placement
   * dispatching through a table the module had already captured.
   *
   * The two getters below keep every read site unchanged — each is still
   * `this.paymentAdapters?.get(...)` — while moving the question to the read.
   * `null` and `undefined` mean the same thing here and both take the
   * no-adapter path the declaration's `whenAbsent` sentence describes.
   */
  private readonly paymentAdaptersAccessor:
    | (() => PaymentAdapterRegistryPort | null)
    | undefined;
  private readonly statusGraph:
    | ((options?: { reload?: boolean }) => Promise<Pick<OrderStatusGraph, 'canTransition' | 'has' | 'isTerminal'>>)
    | undefined;
  private readonly creditAvailability: CreditAvailabilityReadPort | undefined;
  private readonly shippingAdaptersAccessor:
    | (() => ShippingAdapterRegistryPort | null)
    | undefined;

  private get paymentAdapters(): PaymentAdapterRegistryPort | undefined {
    return this.paymentAdaptersAccessor?.() ?? undefined;
  }

  private get shippingAdapters(): ShippingAdapterRegistryPort | undefined {
    return this.shippingAdaptersAccessor?.() ?? undefined;
  }
  private readonly mailer: EmailMailerPort | undefined;
  /**
   * The neighbouring modules' published read models (feature 075).
   *
   * Required, and grouped, because they replace `em.findOne(Organization, …)`
   * and its six siblings: a read that used to run against another module's
   * table through this module's `EntityManager` now runs through the owner's,
   * where its tenant filter applies and where a switched-off owner refuses
   * instead of answering from tables deactivation leaves in place.
   *
   * The two method catalogues are **accessors**: `payment_methods` and
   * `delivery_methods` are deactivatable and declared `degrades-without`, so
   * presence is asked per placement rather than captured here.
   */
  private readonly neighbours: OrderServiceNeighbourPorts;
  /**
   * Feature 075 — the order-confirmation e-mail's two adapter-rendered lines.
   *
   * An accessor rather than a value: `payments` and `shipments` own the two
   * renderer registries and are both deactivatable, so which renderer answers
   * is a question with a different answer per send. `orders` declares both as
   * `degrades-without`, and the accessor answers with this module's own
   * baselines when the owner is not effectively present.
   */
  private readonly confirmationRenderers: (() => OrderConfirmationRenderers) | undefined;
  /** Feature 036 — generates the customer-facing business Order ID. */
  private readonly businessId: BusinessIdGenerator | undefined;
  /**
   * Feature 036 (US3) — recomputes the cart's coupon discount at placement.
   *
   * `PromotionApplyPort` since D-94.5: the read half of the seam is a contract
   * `promotions` publishes and `carts` already resolves under the same
   * container name, so the near-identical interface this file used to declare
   * was a second copy of it that nothing checked against the provider.
   */
  private readonly promotion: PromotionApplyPort | undefined;
  /**
   * The redemption row, written on the placement `EntityManager` (D-94.5).
   *
   * A separate name from `promotion` because it is a separate port: the
   * em-carrying half cannot live in `@endora-commerce/contracts` (FR-034), so `promotions`
   * declares it beside its implementation and this module imports the type.
   */
  private readonly promotionUsageFinalizer: PromotionUsageFinalizer | undefined;
  /**
   * Feature 038 (US4) — resolves the additional confirmation recipients (per-org
   * + Settings-scoped) for an order. Optional; omit ⇒ only the customer is sent.
   */
  private readonly confirmationRecipients:
    | ((input: { organizationId: string; salesChannelId: string }) => Promise<string[]>)
    | undefined;
  /**
   * Feature 047 — resolves the transactional-email sender (set late by
   * composition once the transactional_emails module is built). When present,
   * the order confirmation is rendered from the admin-editable template;
   * otherwise the legacy in-code builder is used (backward compatible).
   */
  private readonly getTransactionalEmailSender:
    | (() => TransactionalEmailSender | undefined)
    | undefined;

  private readonly transitionEffects: OrderTransitionEffectService | undefined;
  private readonly commandBus: Pick<CommandBus, 'run'> | undefined;
  private readonly log: PlatformLogger | undefined;
  /** This module's bundle, for the in-code order confirmation (issue #95). Absent, English. */
  private readonly translate: OrdersTranslate | undefined;
  /** The `core` bundle, for the order e-mail's totals and address labels (issue #2457). */
  private readonly translateCore: OrdersTranslate | undefined;
  private readonly translatePlural: OrdersTranslatePlural | undefined;
  private readonly orderPageUrl:
    | ((orderId: string, channelId: string | null, language: string) => Promise<string | null>)
    | undefined;
  private readonly displayModes: ProductDisplayModePort | undefined;

  constructor(
    private readonly emFactory: () => EntityManager,
    private readonly events: OrderEventBus,
    // Unread since issue #1887: the on-behalf placement's entry is the
    // `order.place` Command's, recorded by the bus. The position stays, so the
    // constructor's callers do not move.
    _auditLog?: AuditPort,
    private readonly creditLimit?: CreditLimitPort,
    accessService?: OrderAccessService,
    paymentDeps?: {
      /**
       * Accessors, not values (D-228) — see the two fields above. An owner
       * that is not effectively present answers `null`, which is the same
       * no-adapter path an omitted accessor takes.
       */
      paymentAdapters?: () => PaymentAdapterRegistryPort | null;
      shippingAdapters?: () => ShippingAdapterRegistryPort | null;
      mailer?: EmailMailerPort;
      confirmationRenderers?: () => OrderConfirmationRenderers;
      neighbours: OrderServiceNeighbourPorts;
      businessId?: BusinessIdGenerator;
      promotion?: PromotionApplyPort;
      promotionUsageFinalizer?: PromotionUsageFinalizer;
      confirmationRecipients?: (input: {
        organizationId: string;
        salesChannelId: string;
      }) => Promise<string[]>;
      /**
       * Issue #103 — `null` is "no channel", read platform-wide. The parameter
       * used to be `string`, so the gate passed `''` for a placement that named
       * no channel; the settings read behind it then threw at the seam guard and
       * the `.catch(() => 0)` reported "no minimum", silently disabling a
       * configured one.
       */
      resolveMinOrderValue?: (salesChannelId: string | null) => Promise<number>;
      resolveChannelFulfilmentStrategy?: (salesChannelId: string) => Promise<FulfilmentStrategy>;
      resolveChannelFulfilmentWarehouseOrder?: (salesChannelId: string) => Promise<string[]>;
      resolveChannelAllowNegativeStock?: (salesChannelId: string) => Promise<boolean>;
      getTransactionalEmailSender?: () => TransactionalEmailSender | undefined;
      /**
       * Records and runs the follow-up a payment-status change owes — the
       * credit release of an order marked paid
       * (`specs/142-order-transition-atomicity/`, D8). Optional only so that
       * a placement-only service can be built without it, and it fails closed:
       * a change that owes a follow-up is refused before anything is written
       * when there is nowhere to record it.
       */
      transitionEffects?: OrderTransitionEffectService;
      /**
       * `specs/186-aggregate-ports/` US4 — runs the operator's payment-status
       * change as the `order.payment_status_transition` Command. Optional only
       * so that a placement-only service can be built without it; the change
       * itself refuses to run without it.
       */
      commandBus?: Pick<CommandBus, 'run'>;
      /**
       * The lifecycle: the status of an order placed with nothing to pay (issue
       * #3575), and whether the pending status a payment method names exists
       * (issue #3976). `reload` reads the graph past the per-process cache,
       * which nothing invalidates across processes.
       */
      statusGraph?: (options?: { reload?: boolean }) => Promise<Pick<OrderStatusGraph, 'canTransition' | 'has' | 'isTerminal'>>;
      /** Whether an organization has credit at all, for the same order. */
      creditAvailability?: CreditAvailabilityReadPort;
      log?: PlatformLogger;
      /**
       * This module's bundle (`_i18n`'s `adminI18nService`), from which the
       * in-code order confirmation takes its sentences in the channel's
       * language. Absent, the e-mail is written in English.
       */
      translate?: OrdersTranslate;
      /**
       * The `core` bundle (`_i18n`'s `adminI18nService`), from which the order
       * e-mail takes its totals and address labels in the order's language
       * (issue #2457). Absent, `email-components`' English or Polish.
       */
      translateCore?: OrdersTranslate;
      /** This module's bundle by count, for the sentence under the first lines of a long order (issue #3670). */
      translatePlural?: OrdersTranslatePlural;
      /** The order's page in the shop it was placed in. Absent, the e-mail has no link to it (issue #3670). */
      orderPageUrl?: (orderId: string, channelId: string | null, language: string) => Promise<string | null>;
      /**
       * `price_lists`' display mode, by which the order e-mail shows net or gross
       * rows (issue #904). Absent, net.
       */
      displayModes?: ProductDisplayModePort;
      /**
       * Resolve the VAT rate (as a fraction, e.g. `0.23`) for a single product
       * line, given the billing country, the product's tax class (its `type`),
       * and the organization's VAT status. Optional only because the parameter
       * chain around it is; unwired, pricing raises
       * {@link MissingTaxAuthorityError} rather than inventing a rate.
       */
      resolveTaxRate?: (input: {
        country: string | null;
        productType: string;
        vatStatus: string;
      }) => Promise<number>;
    },
  ) {
    if (!paymentDeps) {
      throw new Error(
        'OrderService: `paymentDeps.neighbours` is required (feature 075) — the placement ' +
          'path reads six neighbouring modules through their published ports.',
      );
    }
    this.neighbours = paymentDeps.neighbours;
    this.accessService = accessService ?? null;
    this.paymentAdaptersAccessor = paymentDeps?.paymentAdapters;
    this.shippingAdaptersAccessor = paymentDeps?.shippingAdapters;
    this.mailer = paymentDeps?.mailer;
    this.confirmationRenderers = paymentDeps?.confirmationRenderers;
    this.businessId = paymentDeps?.businessId;
    this.promotion = paymentDeps?.promotion;
    this.promotionUsageFinalizer = paymentDeps?.promotionUsageFinalizer;
    this.confirmationRecipients = paymentDeps?.confirmationRecipients;
    this.getTransactionalEmailSender = paymentDeps?.getTransactionalEmailSender;
    this.transitionEffects = paymentDeps?.transitionEffects;
    this.commandBus = paymentDeps?.commandBus;
    this.statusGraph = paymentDeps?.statusGraph;
    this.creditAvailability = paymentDeps?.creditAvailability;
    this.translate = paymentDeps?.translate;
    this.translateCore = paymentDeps?.translateCore;
    this.translatePlural = paymentDeps?.translatePlural;
    this.orderPageUrl = paymentDeps?.orderPageUrl;
    this.displayModes = paymentDeps?.displayModes;
    this.log = paymentDeps?.log;
    this.resolveMinOrderValue = paymentDeps?.resolveMinOrderValue;
    this.resolveChannelFulfilmentStrategy = paymentDeps?.resolveChannelFulfilmentStrategy;
    this.resolveChannelFulfilmentWarehouseOrder =
      paymentDeps?.resolveChannelFulfilmentWarehouseOrder;
    this.resolveChannelAllowNegativeStock = paymentDeps?.resolveChannelAllowNegativeStock;
    this.resolveTaxRate = paymentDeps?.resolveTaxRate;
  }

  /**
   * Feature — real per-product VAT. Resolves the applicable rate for a product
   * line (billing country + product tax class + org VAT status). Unwired ⇒ the
   * order is refused, never priced from a fallback rate (issue #124).
   */
  private readonly resolveTaxRate:
    | ((input: {
        country: string | null;
        productType: string;
        vatStatus: string;
      }) => Promise<number>)
    | undefined;

  /**
   * Sales-channel layer of the fulfilment-strategy precedence chain. Resolves
   * `inventory.fulfilment_strategy` (+ its warehouse order) for a channel via
   * the Settings module, which itself collapses per-channel value → global
   * value → manifest default. Optional; when unwired the order-service falls
   * back to `default_first` / `[]`.
   */
  private readonly resolveChannelFulfilmentStrategy:
    | ((salesChannelId: string) => Promise<FulfilmentStrategy>)
    | undefined;
  private readonly resolveChannelFulfilmentWarehouseOrder:
    | ((salesChannelId: string) => Promise<string[]>)
    | undefined;

  /**
   * Global gate for per-product backorder. Resolves
   * `inventory.allow_negative_stock` for a channel via the Settings module
   * (per-channel value → global value → manifest default `false`). When the
   * gate is off, a product's `backorderEnabled` flag is ignored and orders
   * below available stock are rejected. Optional; when unwired the gate
   * defaults to off.
   */
  private readonly resolveChannelAllowNegativeStock:
    | ((salesChannelId: string) => Promise<boolean>)
    | undefined;

  /**
   * Feature 038 (US3/FR-035) — resolves the minimum order value for a sales
   * channel (0 = no minimum). Gates both Checkout and admin order creation.
   */
  private readonly resolveMinOrderValue:
    | ((salesChannelId: string | null) => Promise<number>)
    | undefined;

  /**
   * Feature 034 — order-confirmation e-mail, dispatched post-commit (best
   * effort; a mail failure never rolls back a placed order). Resolves the
   * customer's address, the line items, and the adapter's e-mail renderer key,
   * then sends the templated confirmation.
   *
   * It answered `void` before (issue #78), and so did every way of not sending
   * it: no mailer in the composition, no customer behind the order, an
   * operator-deactivated template, a code with no definition, and a send that
   * raised. The result names the primary recipient's outcome — the extra
   * confirmation recipients are independent by design and report through the
   * log — and every non-sent path reaches the log whether or not anyone reads
   * the result.
   */
  /**
   * The renderer pair for one confirmation e-mail, asked for per send.
   *
   * Unwired ⇒ this module's own baselines, which is also what a composition
   * with neither `payments` nor `shipments` present gets. Those baselines are
   * not a copy of either module's capability: the registry, the adapter key
   * lookup and a gateway's custom wording stay with their owners and are
   * reached through their ports whenever the owners are there.
   */
  private orderConfirmationRenderers(): OrderConfirmationRenderers {
    return (
      this.confirmationRenderers?.() ?? {
        payment: noGatewayPaymentLineRenderer,
        shipping: noCarrierShippingLineRenderer,
      }
    );
  }

  /**
   * The side the shop shows this buyer prices on: gross where it shows them
   * gross only, resolved from the first line as the storefront resolves it
   * (issue #904). Net where the price module cannot answer: the confirmation of
   * a placed order is sent whatever the state of another module.
   */
  private async amountSide(order: Order, items: readonly OrderItem[]): Promise<'net' | 'gross'> {
    const first = items[0];
    if (!this.displayModes || !first) return 'net';
    try {
      const mode = await this.displayModes.resolveDisplayMode({
        productId: first.productId,
        organizationId: order.organizationId,
        salesChannelId: order.salesChannelId,
        customerKind: 'signed_in',
      });
      return mode === 'gross_only' ? 'gross' : 'net';
    } catch {
      return 'net';
    }
  }

  /**
   * How to pay, for the confirmation e-mail of an order that awaits a bank transfer (issue #3302);
   * `null` for any other. Every copy of the e-mail carries it. Best effort like the send
   * itself: with `invoices` off, or unable to answer, the e-mail says that the shop sends the details.
   */
  private async confirmationTransferDetails(order: Order): Promise<OrderTransferDetails | null> {
    if (!orderAwaitsTransfer(order)) return null;
    try {
      // Issue #3448 — `placed`: a proforma the shop issues by itself is issued before the e-mail names it.
      const details = this.neighbours.orderTransferDetails();
      return (await details?.forOrder(order, { placed: true })) ?? { kind: 'sent_by_shop' };
    } catch {
      return { kind: 'sent_by_shop' };
    }
  }

  /**
   * Where the consumer withdraws from the order (issue #905), `''` for anybody else. When it cannot be
   * read the e-mail goes out without it, and the log says so.
   */
  private async withdrawalAddress(order: Order, language: string): Promise<string> {
    try {
      return (await this.neighbours.withdrawalFunction()?.addressForOrder(order.id, language)) ?? '';
    } catch (error) {
      this.log?.warn(
        { orderId: order.id, error: error instanceof Error ? error.message : String(error) },
        'orders: the confirmation e-mail goes out without the link to the withdrawal form; its address could not be read',
      );
      return '';
    }
  }

  /** What stands under the first lines of a long order, `null` when the e-mail shows them all (issue #3670). */
  private async confirmationMoreLines(order: Order, lineCount: number, language: string): Promise<OrderMoreLines | null> {
    const leftOut = orderLinesLeftOut(lineCount, order.placedByPersonalAccount);
    if (leftOut === 0) return null;
    const channelId = order.salesChannelId ?? null;
    const url = (await this.orderPageUrl?.(order.id, channelId, language)) ?? null;
    const { translate, translatePlural } = this;
    return resolveOrderMoreLines(leftOut, language, { translate, translatePlural }, channelId, url);
  }

  private async sendOrderConfirmation(order: Order): Promise<OrderEmailResult> {
    const emailContext = { orderId: order.id, code: 'order_confirmation' };
    if (!this.mailer) return orderEmailNotSent(undefined, emailContext, 'no_transport');
    const em = this.emFactory();
    const [customer, items] = await Promise.all([
      this.neighbours.customerAccountRead.findById(order.placedByCustomerAccountId),
      // Feature 159 — the confirmation lists the lines in display order.
      loadArrangedOrderLines(em, order.id).then((arranged) => arranged.lines),
    ]);
    if (!customer) return orderEmailNotSent(undefined, emailContext, 'no_recipient');
    // Issue #904 — both sides of every amount, and the side the buyer sees.
    const amounts = { ...orderAmountRows(order, items), side: await this.amountSide(order, items) };

    // Feature 047 — when the transactional_emails module is wired, send the
    // admin-editable template; otherwise fall through to the legacy builder.
    const sender = this.getTransactionalEmailSender?.();
    if (sender) {
      const language = await orderEmailLanguage(em, order, customer.preferredLanguage);
      // Issue #2457 — the totals and address labels in the order's language
      // and wording, as the in-code builder's sentences are below.
      const labels = await resolveOrderTotalsLabels(this.translateCore, language, order.salesChannelId);
      const transfer = await this.confirmationTransferDetails(order);
      const prose = transfer
        ? await resolveOrderConfirmationProse(this.translate, language, order.salesChannelId)
        : ORDER_CONFIRMATION_PROSE_EN;
      const rendererKey =
        this.paymentAdapters?.get(order.paymentMethodSnapshot.adapter ?? '')?.renderers?.email ?? null;
      const deliveryMethod =
        (await this.neighbours.deliveryMethodRead()?.findById(order.deliveryMethodId)) ?? null;
      const shippingRendererKey =
        this.shippingAdapters?.get(deliveryMethod?.adapter ?? '')?.renderers?.email ?? null;
      const variables = buildOrderConfirmationVariables(
        {
          to: customer.email,
          customerFirstName: customer.firstName,
          language,
          order: {
            id: order.id,
            businessId: order.businessId,
            deliveryMethodSnapshot: order.deliveryMethodSnapshot,
            paymentMethodSnapshot: order.paymentMethodSnapshot,
            paymentRendererKey: rendererKey,
            transfer,
            shippingRendererKey,
            withdrawalUrl: await this.withdrawalAddress(order, language),
            subtotal: order.subtotal,
            taxTotal: order.taxTotal,
            discountTotal: order.discountTotal,
            deliveryTotal: order.deliveryTotal,
            total: order.total,
            ...amounts,
            currency: order.currency,
            promotionCode: order.promotionCode ?? null,
            deliveryAddress: order.deliveryAddress,
            billingAddress: order.billingAddress,
          },
          moreLines: await this.confirmationMoreLines(order, items.length, language),
          items: items.map((it) => ({
            productSnapshot: { sku: it.productSnapshot.sku, name: it.productSnapshot.name },
            variantSnapshot: it.variantSnapshot ?? null,
            quantity: it.quantity,
            unitPrice: it.unitPrice,
            lineTotal: it.lineTotal,
          })),
        },
        this.orderConfirmationRenderers(),
        labels,
        prose,
      );
      const messageId = `order_confirmation:${order.id}`;
      const meta = { kind: 'order_confirmation', orderId: order.id };
      // The order's language is already resolved above for the variables, so it
      // is handed to the helper rather than read a second time.
      const result = await sendOrderTransactionalEmail(em, sender, order, {
        orderId: order.id,
        code: 'order_confirmation',
        to: customer.email,
        messageId,
        variables,
        meta,
        language,
        buyerLanguage: customer.preferredLanguage,
      });
      if (this.confirmationRecipients) {
        let extra: string[] = [];
        try {
          extra = await this.confirmationRecipients({
            organizationId: order.organizationId,
            salesChannelId: order.salesChannelId,
          });
        } catch {
          extra = [];
        }
        for (const recipient of extra) {
          if (recipient.toLowerCase() === customer.email.toLowerCase()) continue;
          // Each extra recipient is independent and best-effort: its own
          // not-sent reason goes to the log, and none of them changes the
          // answer about the customer's own copy.
          await sendOrderTransactionalEmail(em, sender, order, {
            orderId: order.id,
            code: 'order_confirmation',
            to: recipient,
            messageId: `${messageId}:${recipient}`,
            variables,
            meta,
            language,
            buyerLanguage: customer.preferredLanguage,
          });
        }
      }
      return result;
    }
    const rendererKey =
      this.paymentAdapters?.get(order.paymentMethodSnapshot.adapter ?? '')?.renderers?.email ??
      null;
    // Feature 035 — resolve the shipping adapter's e-mail renderer key. The
    // delivery snapshot does not store the adapter, so look the method up.
    const deliveryMethod =
      (await this.neighbours.deliveryMethodRead()?.findById(order.deliveryMethodId)) ?? null;
    const shippingRendererKey =
      this.shippingAdapters?.get(deliveryMethod?.adapter ?? '')?.renderers?.email ?? null;
    const language = await orderEmailLanguage(em, order, customer.preferredLanguage);
    // Spec 206 (FR-008 c) — the buyer's e-mail about an order on a channel:
    // that channel's wording, whatever request (or none) this runs in.
    const prose = await resolveOrderConfirmationProse(this.translate, language, order.salesChannelId);
    const labels = await resolveOrderTotalsLabels(this.translateCore, language, order.salesChannelId);
    const message = buildOrderConfirmationEmail(
      {
        to: customer.email,
        language,
        order: {
          id: order.id,
          businessId: order.businessId,
          deliveryMethodSnapshot: order.deliveryMethodSnapshot,
          paymentMethodSnapshot: order.paymentMethodSnapshot,
          paymentRendererKey: rendererKey,
          transfer: await this.confirmationTransferDetails(order),
          shippingRendererKey,
          subtotal: order.subtotal,
          taxTotal: order.taxTotal,
          discountTotal: order.discountTotal,
          deliveryTotal: order.deliveryTotal,
          total: order.total,
          ...amounts,
          currency: order.currency,
          promotionCode: order.promotionCode ?? null,
          deliveryAddress: order.deliveryAddress,
          billingAddress: order.billingAddress,
        },
        moreLines: await this.confirmationMoreLines(order, items.length, language),
        items: items.map((it) => ({
          productSnapshot: { sku: it.productSnapshot.sku, name: it.productSnapshot.name },
          variantSnapshot: it.variantSnapshot ?? null,
          quantity: it.quantity,
          unitPrice: it.unitPrice,
          lineTotal: it.lineTotal,
        })),
      },
      this.orderConfirmationRenderers(),
      prose,
      labels,
    );
    let result: OrderEmailResult;
    try {
      const outcome = await this.mailer.send(message);
      result =
        outcome.status === 'sent'
          ? { sent: true }
          : orderEmailNotSent(undefined, emailContext, outcome.status);
    } catch (error) {
      // A mail failure never rolls back a placed order — but it is named now.
      // A switched-off module is not a delivery failure, so it travels on.
      rethrowIfModuleDisabled(error);
      result = orderEmailNotSent(undefined, emailContext, 'failed', error);
    }

    // Feature 038 (US4) — CC the per-organization + Settings-scoped recipients.
    // Each send is independent and best-effort: a bad recipient is recorded by
    // the mailer but never blocks placement or the other recipients.
    if (this.confirmationRecipients) {
      let extra: string[] = [];
      try {
        extra = await this.confirmationRecipients({
          organizationId: order.organizationId,
          salesChannelId: order.salesChannelId,
        });
      } catch {
        extra = [];
      }
      for (const recipient of extra) {
        if (recipient.toLowerCase() === customer.email.toLowerCase()) continue;
        try {
          const outcome = await this.mailer.send({
            ...message,
            to: recipient,
            messageId: `${message.messageId}:${recipient}`,
          });
          // Each CC is independent, so a suppressed one is named on its own
          // rather than folded into the buyer's result above.
          if (outcome.status !== 'sent') {
            orderEmailNotSent(undefined, emailContext, outcome.status);
          }
        } catch (error) {
          // best-effort per recipient, and each one says so
          rethrowIfModuleDisabled(error);
          orderEmailNotSent(undefined, emailContext, 'failed', error);
        }
      }
    }
    return result;
  }

  /**
   * Feature 034 — resolve a payment method's `statusOnPending` into a valid
   * order status. Returns `undefined` (keep the entity default `new`) when the
   * reference is empty or not a status this module's configured graph holds.
   *
   * Issue #3976: asked of the graph, not of `payment_methods`' enum-backed
   * registry, which knew no status the shop added — an order placed with a
   * method pending in one fell back to `new` — and kept every seeded status the
   * shop deleted. Without a graph wired (a hand-built placement rig) the
   * reference is taken as it is, as it was without a registry.
   *
   * A status the cached graph lacks is looked for once more past the cache
   * before the order falls back to `new`: the graph is cached per process and
   * another process may have just added it. A status the cached graph holds is
   * read again when the order is written ({@link placeableStatus}).
   *
   * A final status falls back to `new` too: the save refuses one as the pending
   * status, but a method saved before it did would otherwise place its orders
   * straight into it, past the transitions that move stock and credit.
   */
  private async resolvePendingStatus(ref: string | undefined): Promise<Order['status'] | undefined> {
    if (!ref) return undefined;
    if (this.statusGraph) {
      let graph = await this.statusGraph();
      if (!graph.has(ref)) graph = await this.statusGraph({ reload: true });
      if (!graph.has(ref) || graph.isTerminal(ref)) return undefined;
    }
    return ref as Order['status'];
  }

  /**
   * Issue #3976 — the status a new order is written in, read again on the
   * placement's own transaction: the graph a process keeps says nothing of a
   * delete made in another, and an order placed in a deleted status cannot be
   * moved afterwards. A status gone by now falls back to `new`, as a pending
   * status the graph lacks does.
   *
   * The row is read `for key share`, which a delete's row lock waits for, and
   * `deleteStatus` takes that lock before it counts the orders in the status:
   * a delete and a placement at the same moment cannot both win. One waits
   * for the other's commit, and then either the order starts in `new` or the
   * delete is refused because an order is in the status.
   *
   * The initial status is never deleted, and without a graph wired (a
   * hand-built placement rig) there is nothing to read it against.
   */
  private async placeableStatus(tx: EntityManager, status: Order['status']): Promise<Order['status']> {
    if (status === ORDER_STATUS_INITIAL || !this.statusGraph) return status;
    const rows = (await tx.execute(
      `select 1 from "order_statuses" where "code" = ? for key share`,
      [status],
    )) as unknown[];
    return rows.length > 0 ? status : ORDER_STATUS_INITIAL;
  }

  /**
   * Issue #3575 — where an order with nothing to pay stands when it is placed: the method's
   * success status, if the lifecycle leads there from the pending one, as for a payment;
   * `undefined` when it does not, and the order keeps its pending status.
   */
  private async settledStatus(pending: Order['status'], success: string): Promise<Order['status'] | undefined> {
    if (success === pending || !this.statusGraph) return pending;
    if ((await this.statusGraph()).canTransition(pending, success)) return success;
    return undefined;
  }

  /**
   * Issue #3976 — the active payment method a placement names, with the statuses
   * a new order takes from it: the pending one, and the one an order with nothing
   * to pay is settled in. They depend on the method alone, so the statuses of the
   * payment method are resolved before the order is written, and the placement
   * uses this very method rather than reading it a second time.
   *
   * Settled rather than thrown: a failed read is raised where the placement
   * checks the method, so the refusal path behind the placement Command still
   * sees it (a working basket is discarded, as for any refusal).
   */
  private async paymentMethodForPlacement(id: string): Promise<PaymentMethodForPlacement> {
    try {
      const method = await this.activePaymentMethod(id);
      if (!method) return { method: null };
      const pending = (await this.resolvePendingStatus(method.statusOnPending)) ?? ORDER_STATUS_INITIAL;
      return { method, pending, settled: await this.settledStatus(pending, method.statusOnSuccess) };
    } catch (error) {
      return { error };
    }
  }

  /** The refusals of `CreditLimitPort.reserve` that say who may pay on credit, without a reservation. */
  private async assertCreditGranted(
    payerOrganizationId: string | null,
    organizationId: string,
    currency: string,
  ): Promise<void> {
    if (!this.creditAvailability) {
      throw new HttpError(500, ERROR_CODES.INTERNAL, 'The credit-limit read is not wired into the order service.');
    }
    const { creditAvailability } = this;
    const credit = payerOrganizationId
      ? await withSystemScope('orders: credit of the related payer', () =>
          creditAvailability.availableFor(payerOrganizationId),
        )
      : await creditAvailability.availableFor(organizationId);
    if (!credit) throw creditNotGranted();
    if (credit.currency !== currency) throw creditCurrencyMismatch();
  }

  /**
   * Feature 034 (US4/FR-013/FR-015) — re-validate the selected payment method's
   * adapter validator for the submission surface. No-op when the adapter
   * registry is not wired or the adapter is unregistered (the active-status
   * check already gates those). API-surface detection is a follow-up; an
   * impersonated submission counts as the admin surface.
   *
   * `salesChannelId` is the channel the placement named, or `null` when it named
   * none (issue #103). It used to be hard-coded `''` here, which told the
   * adapter neither: an empty string is not a channel id, so an adapter reading
   * its own per-channel configuration hit the settings seam guard, and a
   * placement that *did* name a channel had it discarded on the way in.
   */
  private async assertPaymentMethodUsable(
    ctx: CustomerContext,
    method: PaymentMethodRecord,
    salesChannelId: string | null,
  ): Promise<void> {
    const adapter = this.paymentAdapters?.get(method.adapter);
    if (!adapter) {
      // Registered, but its owning module is absent on one of the two axes
      // (issue #96). The buyer-facing lists already dropped this method, so
      // getting here means a direct API submission — refuse it rather than
      // open a payment nothing can settle. An adapter *no* module ever
      // registered keeps the older tolerance: the active-status check is what
      // gates those, and a deployment may legitimately run an offline method
      // whose adapter is not wired.
      const owner = this.paymentAdapters?.ownerOf(method.adapter);
      if (owner) throw new ModuleDisabledError(owner);
      return;
    }
    const surface = ctx.impersonatorAdminUserId ? 'admin' : 'storefront';
    const eligCtx = {
      paymentMethod: {
        id: method.id,
        code: method.code,
        adapter: method.adapter,
        kind: method.kind,
        name: method.name,
        status: method.status,
        additionalPrice: Number(method.additionalPrice),
        statusOnPending: method.statusOnPending,
        statusOnSuccess: method.statusOnSuccess,
        statusOnFailure: method.statusOnFailure,
        salesChannelIds: [] as string[],
      },
      salesChannelId,
      organizationId: ctx.organizationId,
      customerAccountId: ctx.customerAccountId,
      surface: surface as 'admin' | 'storefront',
    };
    const ok =
      surface === 'admin'
        ? await adapter.validateUseOnAdmin(eligCtx)
        : await adapter.validateUseOnStorefront(eligCtx);
    if (!ok) {
      // Issue #86 — its own code, not `VALIDATION_FAILED`, whose message the
      // envelope never replaces: the buyer read this sentence in English.
      throw new HttpError(
        400,
        ERROR_CODES.ORDER_PAYMENT_METHOD_UNAVAILABLE,
        'The selected payment method is not available for this order.',
        { paymentMethodId: method.id },
      );
    }
  }

  /**
   * Feature 035 (US4/FR-014/FR-015) — re-validate the selected shipping
   * method's adapter validator for the submission surface. No-op when the
   * registry is not wired or the adapter is unregistered (the active-status
   * check already gates those). An impersonated submission counts as admin.
   *
   * `salesChannelId` follows the payment twin above, for the same reason.
   */
  private async assertShippingMethodUsable(
    ctx: CustomerContext,
    method: DeliveryMethodRecord,
    salesChannelId: string | null,
  ): Promise<void> {
    const adapter = this.shippingAdapters?.get(method.adapter);
    if (!adapter) {
      // The payment twin's rule, for the same reason (issue #96).
      const owner = this.shippingAdapters?.ownerOf(method.adapter);
      if (owner) throw new ModuleDisabledError(owner);
      return;
    }
    const surface = ctx.impersonatorAdminUserId ? 'admin' : 'storefront';
    const eligCtx = {
      deliveryMethod: {
        id: method.id,
        code: method.code,
        adapter: method.adapter,
        name: method.name,
        cost: { amount: Number(method.cost), currency: method.currency },
        status: method.status,
        statusOnSuccess: method.statusOnSuccess,
        statusOnFailure: method.statusOnFailure,
        salesChannelIds: [] as string[],
        rendererKey: adapter.renderers?.storefront ?? null,
      },
      salesChannelId,
      organizationId: ctx.organizationId,
      customerAccountId: ctx.customerAccountId,
      surface: surface as 'admin' | 'storefront',
    };
    const ok =
      surface === 'admin'
        ? await adapter.validateUseOnAdmin(eligCtx)
        : await adapter.validateUseOnStorefront(eligCtx);
    if (!ok) {
      // Issue #86 — the payment twin's code, for the same reason.
      throw new HttpError(
        400,
        ERROR_CODES.ORDER_DELIVERY_METHOD_UNAVAILABLE,
        'The selected shipping method is not available for this order.',
        { deliveryMethodId: method.id },
      );
    }
  }

  /**
   * Feature 036 — map the payment adapter's `StartPaymentResult` (returned by
   * `onStorefrontOrderCreated`) to the contract `NextAction` surfaced in the
   * place-order response, so the Success Page can route the buyer. The offline
   * bank-transfer adapter carries only an IBAN + reference; the richer
   * `accountDetails` fields it does not supply are left empty (a real gateway
   * adapter fills them).
   */
  private mapNextAction(
    result: StartPaymentResult,
    order: { total: number; currency: string; accountHolder?: string; bankName?: string },
  ): NextAction {
    switch (result.kind) {
      case 'awaiting_transfer':
        return {
          kind: 'awaiting_transfer',
          accountDetails: {
            accountNumber: result.iban ?? '',
            accountHolder: order.accountHolder ?? '',
            bankName: order.bankName ?? '',
            amount: order.total,
            currency: order.currency,
            reference: result.reference,
          },
        };
      case 'redirect':
        return {
          kind: 'redirect_to_gateway',
          url: result.url,
          // The bundled adapters do not carry an expiry; default to +15 min so
          // the response satisfies the contract. A real gateway adapter sets it.
          expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
        };
      case 'none':
      default:
        return { kind: 'none' };
    }
  }

  /**
   * The buyer's effective customer group (issue #177).
   *
   * The account's own group, else the Organization's — the same chain the
   * pricing engine resolves, and the fact the promotion engine's audience
   * filter compares against. Both `computeMonetaryTotals` and the usage context
   * handed to `finalizeUsage` passed a literal `null` here, so a promotion an
   * operator restricted to a group never reduced an order total and every
   * redemption row claimed the buyer belonged to no group.
   */
  private async resolveCustomerGroupId(
    customerAccountId: string,
    organization: OrganizationRecord | null,
  ): Promise<string | null> {
    // Reads through the owners' published ports rather than their entities:
    // this method arrived with #177 while the `orders` cut was in flight, so
    // it was written against `em.findOne(CustomerAccount, …)` and the two
    // merged cleanly in text and not at all in types.
    const account = await this.neighbours.customerAccountRead.findById(customerAccountId);
    return account?.customerGroupId ?? organization?.customerGroupId ?? null;
  }

  /**
   * Single source of truth for order money math (feature 049). Computes the
   * subtotal, per-product VAT (via the injected tax resolver), delivery cost,
   * payment surcharge, and promotion discount for a set of cart lines. Used by
   * both `placeOrder` and the read-only `previewTotal` so the storefront never
   * re-derives pricing on the client and the two can never drift.
   */
  /**
   * The chosen delivery method, but only while it is active — and only while
   * `delivery_methods` is effectively present.
   *
   * The status filter used to be a predicate in the query; it is applied here
   * because `DeliveryMethodReadPort.findById` deliberately does not filter, so
   * that a settlement of an order placed earlier can still name a method an
   * operator has since retired. A *placement* wants the narrow read, and this
   * is where that decision belongs.
   *
   * `null` for an absent owner is the same answer as "not active": the caller
   * refuses the placement with the method-not-active 400, which is the truth —
   * there is no active method catalogue to choose from.
   */
  private async activeDeliveryMethod(id: string) {
    const method = await this.neighbours.deliveryMethodRead()?.findById(id);
    return method && method.status === 'active' ? method : null;
  }

  /**
   * The channel gate, for a caller that has to ask **before** it prepares a
   * placement.
   *
   * `placeOrder` applies the same gate itself, inside its transaction, and that
   * is enough for a caller that hands it the buyer's basket as it stands. Admin
   * order creation and the API-key intake do not: each clears the customer's
   * active basket and reseeds it with the order's lines *before* calling
   * `placeOrder`, so a refusal raised there arrives after the basket has
   * already been replaced. They ask here first, and a refused order leaves the
   * basket exactly as it was.
   */
  async assertMethodsOfferedInChannel(input: {
    salesChannelId: string;
    deliveryMethodId: string;
    paymentMethodId: string;
  }): Promise<void> {
    await assertMethodsOfferedInChannel(this.neighbours, input);
  }

  /** The payment twin of {@link activeDeliveryMethod}. */
  private async activePaymentMethod(id: string) {
    const method = await this.neighbours.paymentMethodRead()?.findById(id);
    return method && method.status === 'active' ? method : null;
  }

  /**
   * Refuses a delivery or payment method the Organization's allow-lists
   * exclude. The one implementation of that rule for this module:
   * {@link placeOrder} and {@link previewTotal} call it, and so do the callers
   * that replace the buyer's basket before they place — admin create and the
   * API-key intake — so that their refusal comes before the basket is touched.
   */
  async assertMethodsAllowedForOrganization(choice: OrganizationMethodChoice): Promise<void> {
    await assertMethodsAllowedForOrganization(this.neighbours.organizationRestriction, choice);
  }

  private async computeMonetaryTotals(input: {
    items: Array<{
      productId: string;
      variantId?: string | null;
      quantity: number;
      unitPrice: string | number;
      currency: string;
    }>;
    productById: Map<string, { type: string }>;
    vatStatus: string;
    taxCountry: string | null;
    deliveryCost: string | number;
    paymentSurcharge: string | number;
    currency: string;
    appliedPromotionCode: string | null;
    salesChannelId: string | null;
    organizationId: string;
    /** The buyer's effective group — see {@link resolveCustomerGroupId}. */
    customerGroupId: string | null;
    /** Who the usage limits per customer are counted for: the account `finalizeUsage` counts, on a payer's terms too. */
    customerAccountId: string;
  }): Promise<{
    /** The same totals as two-place decimal strings — what placement stores (issue #417). */
    money: ReturnType<typeof orderTotalsMoney>;
    currency: string;
    appliedPromotionCode: string | null;
    appliedPromotions: PromotionApplication['appliedPromotions'];
  }> {
    const { items, productById, currency } = input;

    // Real VAT: resolve the rate per product tax class (its `type`) against the
    // billing country + org VAT status. VAT-exempt / reverse-charge orgs resolve
    // to 0.
    //
    // There is no fallback rate (issue #124). A flat 23% invented here because
    // no resolver was wired put a figure no rule in the deployment supports onto
    // a real order and a real invoice, and it did so most confidently exactly
    // when the tax authority was missing. An order the platform cannot price is
    // refused; the refusal is loud, and an audit six months later is not.
    const resolveTaxRate = this.resolveTaxRate;
    if (!resolveTaxRate) throw new MissingTaxAuthorityError();
    const rateByType = await taxRatesByProductType(
      { vatStatus: input.vatStatus, country: input.taxCountry },
      items.map((it) => productById.get(it.productId)?.type ?? 'simple'),
      resolveTaxRate,
    );
    // Every product type in `items` seeded the map above, so a miss here is a
    // programming error rather than an unpriced line — and 0 is the only value
    // that cannot be mistaken for a resolved rate.
    const rateForProductId = (productId: string): number =>
      rateByType.get(productById.get(productId)?.type ?? 'simple') ?? 0;

    // Promotion engine — includes automatic (couponless) promotions plus the
    // cart's applied coupon. No-op when no promotion port is wired.
    //
    // Issue #904 (ruling D3 of #926) — what a promotion takes off the delivery
    // lowers the delivery itself, so a free delivery carries no VAT; the
    // discount is what is taken off the goods.
    let charged = { deliveryTotal: roundHalfUp(input.deliveryCost), discountTotal: '0.00' };
    let appliedPromotionCode: string | null = null;
    let appliedPromotions: PromotionApplication['appliedPromotions'] = [];
    let lineDiscounts: number[] | undefined;
    if (this.promotion) {
      const snapshot: CartSnapshot = {
        organizationId: input.organizationId,
        customerGroupId: input.customerGroupId,
        currency,
        lines: items.map((it) => ({
          productId: it.productId,
          variantId: it.variantId ?? null,
          categoryIds: [],
          quantity: it.quantity,
          unitPrice: { amount: Number(it.unitPrice), currency: it.currency },
          // Issue #1350 — the rate this order charges the line at: a percent-off
          // or free-unit promotion computes on the gross the buyer pays.
          taxRate: rateForProductId(it.productId),
        })),
        deliveryTotal: Number(roundHalfUp(input.deliveryCost)),
        promotionCode: input.appliedPromotionCode ?? null,
        salesChannelId: input.salesChannelId ?? null,
        customerAccountId: input.customerAccountId,
      };
      const application = await this.promotion.applyToCart(snapshot);
      if (application.discountTotal > 0) {
        charged = discountedDelivery({
          deliveryCost: input.deliveryCost,
          discountTotal: application.discountTotal,
          deliveryLeft: application.deliveryTotal,
        });
        appliedPromotionCode = input.appliedPromotionCode ?? null;
        appliedPromotions = application.appliedPromotions;
        lineDiscounts = application.lineDiscounts;
      }
    }

    // The one VAT method (issue #417, owner ruling of 2026-10-24): VAT per rate
    // on the sum of the nets at that rate (`vatByRate`), rounded once per rate;
    // the total rounded once. Delivery and the surcharge follow the goods' rates
    // (issue #904).
    const money = orderTotalsMoney({
      lines: items.map((it) => ({
        unitPrice: it.unitPrice,
        quantity: it.quantity,
        taxRate: rateForProductId(it.productId),
      })),
      deliveryTotal: charged.deliveryTotal,
      paymentSurcharge: input.paymentSurcharge,
      discountTotal: charged.discountTotal,
      lineDiscounts,
    });

    return {
      money,
      currency,
      appliedPromotionCode,
      appliedPromotions,
    };
  }

  /**
   * Read-only total preview (feature 049) for the caller's active cart with a
   * chosen delivery + payment method. Uses the same computation as placeOrder,
   * so the storefront can display the exact amount (e.g. for the inline Stripe
   * Payment Element) without re-deriving pricing on the client.
   */
  /**
   * `specs/182-related-payers/` (FR-060, FR-063, FR-068) — the payer a placement or
   * preview names, vouched for by `relatedPayerPolicyPort` (on the placement's own
   * transaction when given), with its allowed billing address and its record. The
   * payer's address is read through the port, under its system scope: under the
   * buyer's ambient context `addressRead` would answer it as absent (research R-5).
   */
  /**
   * `specs/182-related-payers/` FR-112 — who promotions are evaluated (and their use recorded)
   * for: the payer and its customer group on the payer's commercial terms, with no customer
   * account's own group (A-18); otherwise the buyer and its effective group.
   */
  async #promotionBuyer(
    ctx: CustomerContext,
    org: OrganizationRecord | null,
    payer: VouchedPayer | null,
  ): Promise<{ organizationId: string; customerGroupId: string | null }> {
    if (payer && payer.usable.commercialTerms === 'payer') {
      return { organizationId: payer.usable.payerOrganizationId, customerGroupId: payer.organization.customerGroupId ?? null };
    }
    return { organizationId: ctx.organizationId, customerGroupId: await this.resolveCustomerGroupId(ctx.customerAccountId, org) };
  }

  /**
   * Issue #3309 — why the payer a quote names cannot pay for its order now, or `null`. Judged by
   * the rule of any order's payer ({@link #vouchPayer}); without `related_payers` nothing can
   * vouch for one, so the order is stopped rather than placed on the buyer.
   */
  async #quotePayerRefusal(
    ctx: CustomerContext,
    quotePayer: QuotePayer,
    salesChannelId: string,
    cart: Pick<CartRecord, 'buyingForOrganizationId' | 'buyingForTerms'> | null,
    tx?: EntityManager,
  ): Promise<QuotePayerRefusal | null> {
    if (quotePayer.payerOrganizationId !== null && !effectiveState.isPresent('related_payers')) return 'not_usable';
    try {
      if (quotePayer.payerOrganizationId !== null) {
        await this.#vouchPayer(ctx, quotePayer.payerOrganizationId, undefined, salesChannelId, cart, tx);
      }
      assertCartContextNamed(cart, quotePayer.payerOrganizationId);
      return null;
    } catch (error) {
      rethrowIfModuleDisabled(error);
      if (!(error instanceof HttpError) || error.code !== ERROR_CODES.RELATED_PAYER_NOT_USABLE) throw error;
      return quotePayerRefusalFor((error.details as { reason?: unknown } | undefined)?.reason);
    }
  }

  async #vouchPayer(
    ctx: CustomerContext,
    payerOrganizationId: string,
    billingAddressId: string | undefined,
    salesChannelId: string,
    cart: Pick<CartRecord, 'buyingForOrganizationId' | 'buyingForTerms'> | null,
    tx?: EntityManager,
  ): Promise<VouchedPayer> {
    const policy = this.neighbours.relatedPayerPolicy;
    if (!policy) {
      throw new HttpError(503, ERROR_CODES.MODULE_DISABLED, 'Related payers are not available.', {
        module: 'related_payers',
      });
    }
    const subject = {
      buyerOrganizationId: ctx.organizationId,
      customerAccountId: ctx.customerAccountId,
      salesChannelId,
    };
    const usable = await policy.assertUsable(subject, payerOrganizationId, {
      ...(tx ? { tx } : {}),
      ...(billingAddressId ? { billingAddressId } : {}),
    });
    // FR-060, FR-110 — a link on the payer's terms is chosen on the cart, which reprices for
    // the payer first; placement re-checks that the cart is still in that context (FR-116).
    if (
      usable.commercialTerms === 'payer' &&
      !(cart?.buyingForTerms === 'payer' && cart.buyingForOrganizationId === payerOrganizationId)
    ) {
      throw new HttpError(422, ERROR_CODES.RELATED_PAYER_NOT_USABLE, 'This payer cannot be used for this order right now.', {
        reason: 'payer_terms_need_cart',
      });
    }
    // FR-116 — a cart priced on the payer's terms whose link has since turned to the buyer's:
    // its prices are no longer vouched for. Refused before anything is written; the next cart
    // read reprices it for the buyer and says why.
    if (
      cart?.buyingForTerms === 'payer' &&
      cart.buyingForOrganizationId === payerOrganizationId &&
      usable.commercialTerms !== 'payer'
    ) {
      throw new HttpError(422, ERROR_CODES.RELATED_PAYER_NOT_USABLE, 'This payer cannot be used for this order right now.', {
        reason: 'payer_terms_changed',
      });
    }
    const organization = await this.neighbours.organizationDetails.findById(payerOrganizationId);
    if (!organization) {
      throw new HttpError(422, ERROR_CODES.RELATED_PAYER_NOT_USABLE, 'This payer cannot be used for this order right now.', {
        reason: 'payer_missing',
      });
    }
    let billing: AddressRecord | null = null;
    if (billingAddressId) {
      const addresses = await policy.payerBillingAddresses(subject, payerOrganizationId);
      billing = addresses.find((a) => a.id === billingAddressId) ?? null;
      if (!billing) {
        throw new HttpError(403, ERROR_CODES.ADDRESS_NOT_OWNED, 'Address does not belong to the caller organization.');
      }
    }
    return { usable, organization, billing };
  }

  /**
   * The payment method checked against the **payer's** allow-list, the delivery method
   * against the buyer's (FR-066, RP-9). The payer's rows are `@OrgScoped`: read under the
   * buyer's context they come back empty, which the gate reads as "unrestricted" — so
   * the read runs under a system scope with the payer id from the validated link.
   */
  async #assertMethodsAllowedForPayer(
    ctx: CustomerContext,
    payer: VouchedPayer,
    choice: { deliveryMethodId: string; paymentMethodId: string },
  ): Promise<void> {
    await this.assertMethodsAllowedForOrganization({
      organizationId: ctx.organizationId,
      deliveryMethodId: choice.deliveryMethodId,
    });
    await withSystemScope('orders: payment methods of the related payer', () =>
      this.assertMethodsAllowedForOrganization({
        organizationId: payer.usable.payerOrganizationId,
        paymentMethodId: choice.paymentMethodId,
      }),
    );
  }

  async previewTotal(
    ctx: CustomerContext,
    req: {
      deliveryMethodId: string;
      paymentMethodId: string;
      billingAddressId?: string | undefined;
      /** `specs/182-related-payers/` FR-064 — preview as placement with this payer. */
      payerOrganizationId?: string | undefined;
      /**
       * The channel the previewed order would be placed on. The storefront
       * route passes the request's resolved channel. Like placement, preview
       * uses the system default when no channel is named.
       */
      salesChannelId?: string | undefined;
    },
    options: {
      /** The language the response is answered in — names a below-minimum line's product (feature 155). */
      language?: string | undefined;
      /**
       * Issue #1373 — the channel language the request's `Accept-Language`
       * asks for (`requestScopeLanguage`), the one the basket's lines were
       * judged in and the one `placeOrder` takes as `languageTag`. When given,
       * the basket's availability and names are judged in it; otherwise in the
       * channel language `language` names, else the channel's default.
       */
      languageTag?: string | undefined;
      /** Issue #3892 — preview the order placed from this basket, not from the active one. */
      basket?: CartWithItems | undefined;
    } = {},
  ): Promise<ReturnType<typeof orderSummaryNumbers> & {
    currency: string;
    belowMinimumLines: OrderPreviewTotalResponse['belowMinimumLines'];
    quoteCommitmentRefusal: QuoteCommitmentRefusal | null;
    /** Issue #3309 — the payer the quote names, and why placement stops the order for it; `null`: no rule. */
    quotePayer: (QuotePayer & { refusal: QuotePayerRefusal | null }) | null;
  }> {
    // `cartReadPort` reads and prices the preview snapshot (D-169). Only
    // placement passes its transaction to `cartPlacementApply`.
    const org = await this.neighbours.organizationDetails.findById(ctx.organizationId);
    //
    // `organizationId: null` is deliberate and preserves the query this
    // replaces exactly. `CartReadPort` adds an `organization_id` predicate when
    // it is given one, and the read here — like placement's — filtered on the
    // customer account and the status alone; `Cart` is `@CustomerScoped`, so
    // the tenant guard is on the customer and not on the organisation, and
    // `carts.organization_id` is nullable for a customer account that has none.
    // A basket of another Organization than the buyer's is not left out by the
    // query but refused below by name (`assertCartOfOrganization`, issue #3375):
    // left out, it would read as an empty cart.
    //
    // The basket previewed is the one of the channel previewed
    // (`specs/154-sales-channel-access/`), resolved the way placement resolves
    // the order's: the channel named, else the system default.
    const em = this.emFactory();
    const basketChannel =
      (req.salesChannelId ? await em.findOne(SalesChannel, { id: req.salesChannelId }) : null) ??
      (await em.findOne(SalesChannel, { systemDefault: true }));
    if (!basketChannel) throw new NoSystemDefaultChannel();
    const basketChannelId = basketChannel.id;
    const orderCurrency = basketChannel.defaultCurrency;
    const basket =
      options.basket ??
      (await this.neighbours.cartRead.findActiveForCustomer({
        customerAccountId: ctx.customerAccountId,
        organizationId: null,
        salesChannelId: basketChannelId,
      }));
    const cart = basket?.cart ?? null;
    const items = basket?.items ?? [];
    if (!cart || items.length === 0) {
      throw new HttpError(409, ERROR_CODES.CART_EMPTY, 'Cart is empty.');
    }
    assertCartOfOrganization(cart, ctx.organizationId);
    // `specs/182-related-payers/` — the payer, vouched for as placement will (FR-064).
    const payer = req.payerOrganizationId
      ? await this.#vouchPayer(ctx, req.payerOrganizationId, req.billingAddressId, basketChannelId, cart)
      : null;
    assertCartContextNamed(cart, req.payerOrganizationId);
    // The same refusal the placement gives, so a checkout is never shown totals
    // for a method its Organization — or its payer — may not use.
    if (payer) {
      await this.#assertMethodsAllowedForPayer(ctx, payer, req);
    } else {
      await this.assertMethodsAllowedForOrganization({
        organizationId: ctx.organizationId,
        deliveryMethodId: req.deliveryMethodId,
        paymentMethodId: req.paymentMethodId,
      });
    }
    const deliveryMethod = await this.activeDeliveryMethod(req.deliveryMethodId);
    if (!deliveryMethod) throw deliveryMethodNotActive(req.deliveryMethodId);
    const paymentMethod = await this.activePaymentMethod(req.paymentMethodId);
    if (!paymentMethod) throw paymentMethodNotActive(req.paymentMethodId);
    await assertMethodsOfferedInChannel(this.neighbours, {
      salesChannelId: basketChannelId,
      deliveryMethodId: deliveryMethod.id,
      paymentMethodId: paymentMethod.id,
    });
    assertDeliveryCurrency(orderCurrency, deliveryMethod.currency, items);
    // Feature 163 (FR-006) — the lines whose product is no longer available
    // in the basket's channel are reported as placement will refuse them.
    // Issue #1373 — in the request's scope language when it is given, as
    // placement judges them, so the preview and the order agree.
    const basketLanguage = resolveScopeLanguage(basketChannel, options.languageTag ?? options.language);
    // Feature 155 (FR-008, FR-036, FR-037; research R19) — the lines placement
    // will refuse, judged by the same rule with the quote source assessed by the
    // lock-free twin of placement's vouch. Advisory: placement binds.
    // `specs/202-product-visibility-rules/` FR-090 — assessed before the
    // catalogue read, as placement vouches it: the lines bound to the quote it
    // accepts keep a product only the website rule leaves out.
    const quoteSource = await this.#previewedQuoteRequestSource(
      ctx.organizationId,
      cart.sourceQuoteRequestId,
      items,
    );
    const catalogue = await readBasketCatalogue(this.neighbours.catalogProductRead, items, (products) =>
      availableOnly(this.neighbours.catalogProductAvailability, products, {
        channelId: basketChannelId,
        languageCode: basketLanguage,
        organizationId: ctx.organizationId,
        admitRuleExcludedIds: quoteBoundProductIds(items, quoteSource.sourceQuoteRequestId),
      }),
    );
    const productById = new Map(catalogue.products.map((p) => [p.id, p]));
    const namesAtBasket = await this.#namesAt(
      catalogue.products.map((p) => p.id),
      basketChannelId,
      basketLanguage,
    );

    const belowMinimumLines = belowMinimumLinesOf(
      evaluateBasketMinimums(cart, items, catalogue, quoteSource.honoursExemptions),
      (productId) => this.#productName(productById, productId, namesAtBasket),
    );
    // Issue #167 — the quote prices placement will refuse, by the same rule.
    const quoteCommitmentRefusal = await this.#quoteCommitmentRefusal(
      ctx.organizationId,
      cart,
      items,
      quoteSource.quoteRequest,
    );
    // Issue #3309 — the payer the quote names, and whether placement will stop the order for it.
    const quotePayer = quotePayerOf(quoteSource);
    const quotePayerRefusal = quotePayer
      ? await this.#quotePayerRefusal(ctx, quotePayer, basketChannelId, cart)
      : null;
    // Placement owns the drift refusal and refresh. Preview uses the same
    // pricing answer without writing: only confirmed snapshots can cause a
    // line-currency refusal, but its details still describe the stored basket.
    const priceDrift = await this.neighbours.cartRead.findPriceDrift({
      cart,
      items,
      organizationId: ctx.organizationId,
    });
    const driftByItem = new Map(priceDrift.map((line) => [line.cartItemId, line]));
    if (items.some((item) => !driftByItem.has(item.id) && item.currency !== orderCurrency)) {
      throw orderCurrencyMismatch(orderCurrency, items);
    }

    const unavailableItems = new Set(belowMinimumLines
      .filter((line) => line.kind === 'product_unavailable')
      .map((line) => line.cartItemId));
    const previewItems: typeof items = [];
    const unavailablePriceItemIds: string[] = [];
    const offCurrencyPriceItemIds: string[] = [];
    let unpricedProductId: string | undefined;
    for (const item of items) {
      const drift = driftByItem.get(item.id);
      if (!drift) {
        previewItems.push(item);
      } else if (drift.currentUnitPrice !== null && drift.currentCurrency === orderCurrency) {
        previewItems.push({ ...item, unitPrice: drift.currentUnitPrice, currency: drift.currentCurrency });
      } else if (unavailableItems.has(item.id)) {
        // The existing unavailable-product diagnostic carries a historical
        // total alongside its blocker. Keep that response only when the stored
        // amount is already in the channel currency and no current price exists.
        if (drift.currentUnitPrice === null && item.currency === orderCurrency) previewItems.push(item);
        else unavailablePriceItemIds.push(item.id);
      } else if (drift.currentUnitPrice !== null && drift.currentCurrency !== null) {
        offCurrencyPriceItemIds.push(item.id);
      } else {
        unpricedProductId ??= item.productId;
      }
    }
    // Like placement, prefer availability to pricing when both are refusals.
    // A historical fallback remains advisory; any refusal suppresses all totals.
    if (unavailablePriceItemIds.length > 0) {
      throw new HttpError(404, ERROR_CODES.PRODUCT_NOT_FOUND, 'Product not found.', { cartItemIds: unavailablePriceItemIds });
    }
    if (offCurrencyPriceItemIds.length > 0) {
      const currentPriceCurrencies = items.map((item) => {
        const drift = driftByItem.get(item.id);
        return offCurrencyPriceItemIds.includes(item.id) && drift?.currentCurrency
          ? { currency: drift.currentCurrency }
          : item;
      });
      throw orderCurrencyMismatch(orderCurrency, currentPriceCurrencies);
    }
    if (unpricedProductId !== undefined) {
      throw new HttpError(422, ERROR_CODES.CART_PRODUCT_UNPRICED, 'This product has no orderable price in the channel currency.', {
        productId: unpricedProductId,
      });
    }
    assertPaymentSurchargeCurrency(paymentMethod, orderCurrency, items);

    // Tax country: prefer the selected billing address (matches placeOrder),
    // else the organization's registered country.
    let taxCountry: string | null = (payer?.organization ?? org)?.registeredAddress?.country ?? null;
    if (payer) {
      // FR-064 — the payer's chosen billing address, read through the policy port.
      if (payer.billing) taxCountry = payer.billing.country;
    } else if (req.billingAddressId) {
      const billing = await this.neighbours.addressRead.findById(
        ctx.organizationId,
        req.billingAddressId,
        { liveOnly: true },
      );
      if (billing) taxCountry = billing.country;
    }

    const totals = await this.computeMonetaryTotals({
      items: previewItems,
      productById,
      // FR-064 — tax from the payer's VAT status when one is named.
      vatStatus: (payer?.organization ?? org)?.vatStatus ?? 'vat_payer',
      taxCountry,
      deliveryCost: deliveryMethod.cost,
      paymentSurcharge: paymentMethod.additionalPrice ?? '0',
      currency: orderCurrency,
      appliedPromotionCode: cart.appliedPromotionCode ?? null,
      salesChannelId: cart.salesChannelId ?? null,
      // FR-112 — on the payer's terms, promotions are evaluated for the payer.
      ...(await this.#promotionBuyer(ctx, org, payer)),
      customerAccountId: ctx.customerAccountId,
    });

    return {
      ...orderSummaryNumbers(totals.money),
      currency: totals.currency,
      belowMinimumLines,
      quoteCommitmentRefusal,
      quotePayer: quotePayer && { payerOrganizationId: quotePayer.payerOrganizationId, refusal: quotePayerRefusal },
    };
  }

  /**
   * Issue #167 — whether the basket's quote prices may still be ordered at
   * (`../domain/quote-commitment.ts`): every quote a line is priced at the
   * agreement of is read again, **now**, over the port `quote_requests`
   * publishes, and must still be in force and inside its validity date.
   *
   * Independent of {@link #vouchedQuoteRequestSource}, which decides what the
   * order *names*; this decides whether it may be placed at those prices at
   * all. The quote the source judgement already read is reused rather than
   * read twice.
   *
   * Presence is asked first, as for the source: with `quote_requests` off
   * nothing can confirm an agreed price, so a basket that relies on one is
   * refused (`unavailable`, fail-closed) and an ordinary basket is untouched.
   * No `catch` around the port — a read that fails is a failed placement, not
   * a price taken on trust.
   */
  async #quoteCommitmentRefusal(
    organizationId: string,
    cart: { sourceQuoteRequestId: string | null },
    items: ReadonlyArray<QuoteCommitmentLine>,
    alreadyRead: QuoteRequestRecord | null,
  ): Promise<QuoteCommitmentRefusal | null> {
    const relied = quotesReliedOn(cart, items);
    if (relied.quoteRequestIds.length === 0 && !relied.unattributed) return null;
    const quoteRequests = this.neighbours.quoteRequestRead();
    const quotes = new Map<string, QuoteCommitmentQuote | null>();
    if (quoteRequests) {
      for (const id of relied.quoteRequestIds) {
        quotes.set(id, alreadyRead?.id === id ? alreadyRead : await quoteRequests.findById(id));
      }
    }
    return judgeQuoteCommitments({
      organizationId,
      relied,
      quoteDeskPresent: quoteRequests !== null,
      quotes,
      now: new Date(),
    });
  }

  /**
   * The Quote Request an order may name as its source, and whether the basket's
   * quote-seeded lines keep their exemption from the minimums
   * (`specs/143-crm-sales-opportunities/`, FR-100 … FR-103; feature 155,
   * FR-036, research R19).
   *
   * The basket carries a claim, never a fact: `carts` records what the
   * converting module said and judges nothing. So the request is read again
   * here, over the port its owner publishes, and
   * {@link judgeQuoteRequestSource} decides — same Organization, still
   * convertible, an agreed line still on the basket. A refused claim is logged
   * and dropped; it never refuses the placement by itself, because the buyer is
   * ordering a basket they are entitled to order and only its provenance is in
   * doubt. What it does take away is the exemption: a seeded line below its
   * minimum is then refused by the minimum check like any other line, and so is
   * one whose quote's validity has lapsed ({@link quoteSourceHonoursExemptions}).
   *
   * No `catch` around the port. Presence is asked first, which is the degrade
   * the manifest declares — and with the module off nothing can vouch for the
   * claim, so no line is exempt (fail-closed, R17); a read that fails for any
   * other reason is a failed placement, not an order silently detached from
   * its quote.
   *
   * **One request, one Order — held here and not by the request's status.**
   * `quote_requests` completes a request in reaction to `order.created.v1`,
   * after this transaction has committed, so its status says `Approved` for a
   * moment longer than it is true (and for good, if the process stops in that
   * moment). Two baskets can carry one request — the buyer who raised it and
   * the Organization's administrator may both convert it — so placement asks
   * its own table whether an Order already names the request, behind a
   * transaction-scoped advisory lock on the request's id. The lock is what
   * makes two concurrent placements take turns: without it both count zero
   * under `read committed`, both stamp, and both keep the exemption.
   *
   * **The lock is not taken here** (`specs/219-quote-base-document/`, research
   * R-06). Placement takes it, before this is called, in **one** call to
   * {@link lockQuoteSources} with the distinct, sorted set of the basket's mark
   * and every quote a line relies on. Taken here, first and alone, the mark's
   * lock would come before the lines' locks, and two baskets with crossed marks
   * and lines (mark X with a line of Y, mark Y with a line of X) would wait on
   * each other for ever.
   *
   * **Lock order (feature 155, plan I7; spec 219).** The locks are taken right
   * after the basket is read and before its products are
   * (`specs/202-product-visibility-rules/` FR-090: the vouched quote decides
   * which lines that read admits) — before the minimum check, the value gate,
   * the business id, any stock reservation and the credit reservation — so the
   * exemption is granted under the same lock that makes "no Order names it yet"
   * true, and the lock is held to commit. A placement therefore takes, in this
   * order: the quotes' advisory locks, in id order (only for a basket that
   * relies on a quote), then the `stock_levels` row locks
   * (`lockStockForPlacement`), then the business-id sequence and its own
   * rows, then the row of the basket's cart (`closeForOrder`, issue #3526), and
   * after it the payment and the credit reservation. A share that closes a quote takes the same advisory lock
   * (`lockForSupersession`) and only then the quote rows, which placement never
   * locks. An ordinary basket never takes an advisory lock, and no placement
   * takes one after a row lock, so no transaction waits for an advisory lock
   * while holding a row another one needs: there is no cycle to deadlock on.
   * Two placements of one request simply take turns for the whole placement
   * instead of its tail.
   */
  async #vouchedQuoteRequestSource(
    tx: EntityManager,
    organizationId: string,
    claimedQuoteRequestId: string | null,
    basketLines: ReadonlyArray<{ productId: string; variantId: string | null; unitPrice: string }>,
  ): Promise<QuoteRequestSourceAssessment> {
    if (!claimedQuoteRequestId) return NO_QUOTE_REQUEST_SOURCE;
    const quoteRequests = this.neighbours.quoteRequestRead();
    if (!quoteRequests) return NO_QUOTE_REQUEST_SOURCE;
    // The request's lock is already held: placement took it with every other quote the basket
    // relies on, in one sorted call (`lockQuoteSources`), before this read.
    return this.#assessQuoteRequestSource(quoteRequests, {
      organizationId,
      claimedQuoteRequestId,
      basketLines,
      countOrdersNamingIt: () => tx.count(Order, { sourceQuoteRequestId: claimedQuoteRequestId }),
      logRefusal: true,
    });
  }

  /**
   * The checkout preview's read-only twin of {@link #vouchedQuoteRequestSource}
   * (feature 155, research R19 *Checkout preview*): the same port reads, the
   * same judge and validity rule, and the "already ordered" count on this
   * module's **own** `Order` table through a fresh fork — no transaction and no
   * lock. Under a race (another basket of the same request placing between the
   * preview and the placement) the two can disagree; placement is binding and
   * the preview advisory, as it is for stock.
   */
  async #previewedQuoteRequestSource(
    organizationId: string,
    claimedQuoteRequestId: string | null,
    basketLines: ReadonlyArray<{ productId: string; variantId: string | null; unitPrice: string }>,
  ): Promise<QuoteRequestSourceAssessment> {
    if (!claimedQuoteRequestId) return NO_QUOTE_REQUEST_SOURCE;
    const quoteRequests = this.neighbours.quoteRequestRead();
    if (!quoteRequests) return NO_QUOTE_REQUEST_SOURCE;
    return this.#assessQuoteRequestSource(quoteRequests, {
      organizationId,
      claimedQuoteRequestId,
      basketLines,
      countOrdersNamingIt: () =>
        this.emFactory().fork().count(Order, { sourceQuoteRequestId: claimedQuoteRequestId }),
      logRefusal: false,
    });
  }

  /**
   * The checkout preview's quote-source answer, published as
   * `OrderQuoteSourcePort` (feature 155, FR-039; `contracts/cart-and-checkout-api.md`
   * §12) — so `carts`' submit-for-approval judges a basket's quote-seeded lines
   * exactly as the preview does: {@link #previewedQuoteRequestSource}, lock-free,
   * fail-closed while `quote_requests` is off. Advisory; placement re-checks.
   */
  async quoteSourceHonoursExemptions(input: {
    organizationId: string;
    quoteRequestId: string;
    basketLines: ReadonlyArray<{ productId: string; variantId: string | null; unitPrice: string }>;
  }): Promise<boolean> {
    const assessed = await this.#previewedQuoteRequestSource(
      input.organizationId,
      input.quoteRequestId,
      input.basketLines,
    );
    return assessed.honoursExemptions;
  }

  /**
   * `specs/219-quote-base-document/` (FR-056, research R-06) — `OrderQuoteSourcePort.lockForSupersession`:
   * placement's lock on the quote, taken on the caller's transaction, and whether an Order names the
   * quote, counted under it. A call outside a transaction throws: the lock would end with the
   * statement and protect nothing.
   */
  async lockForSupersession(input: { quoteRequestId: string; tx: unknown }): Promise<{ orderExists: boolean }> {
    const tx = input.tx as EntityManager;
    if (typeof tx?.isInTransaction !== 'function' || !tx.isInTransaction()) {
      throw new Error('lockForSupersession must be called inside a transaction: the lock is held until it ends.');
    }
    await lockQuoteSources(tx, [input.quoteRequestId]);
    const orders = await tx.count(Order, { sourceQuoteRequestId: input.quoteRequestId }, { filters: false });
    return { orderExists: orders > 0 };
  }

  async #assessQuoteRequestSource(
    quoteRequests: QuoteRequestReadPort,
    input: {
      organizationId: string;
      claimedQuoteRequestId: string;
      basketLines: ReadonlyArray<{ productId: string; variantId: string | null; unitPrice: string }>;
      countOrdersNamingIt: () => Promise<number>;
      logRefusal: boolean;
    },
  ): Promise<QuoteRequestSourceAssessment> {
    const { organizationId, claimedQuoteRequestId } = input;
    const alreadyOrdered = (await input.countOrdersNamingIt()) > 0;
    const quoteRequest = await quoteRequests.findById(claimedQuoteRequestId);
    const quoteRequestLines = quoteRequest ? await quoteRequests.listItems(quoteRequest.id) : [];
    const judged = judgeQuoteRequestSource({
      orderOrganizationId: organizationId,
      quoteRequest,
      alreadyOrdered,
      quoteRequestLines,
      basketLines: input.basketLines,
    });
    const honoursExemptions = quoteSourceHonoursExemptions(judged, quoteRequest, new Date());
    if (judged.accepted) {
      return { sourceQuoteRequestId: claimedQuoteRequestId, quoteRequest, honoursExemptions, quoteRequestLines };
    }
    if (input.logRefusal) {
      this.log?.warn(
        { claimedQuoteRequestId, organizationId, reason: judged.reason },
        '[orders] the basket names a quote request this order may not carry; placing it without a source',
      );
    }
    // A refused source carries nothing of the request — its grouping included (FR-052).
    return { sourceQuoteRequestId: null, quoteRequest, honoursExemptions, quoteRequestLines: [] };
  }

  /**
   * Issue #169 — a refused placement leaves no working basket behind: the
   * placement's own refusal path calls this, and so does a caller that refuses
   * the request before the placement runs (`orderCommandPort.place`'s
   * `422 VALIDATION_FAILED`, `specs/186-aggregate-ports/` US11). Never throws:
   * the refusal travels whatever happens here, and a leftover working basket is
   * nobody's basket and is read by nothing.
   */
  async discardRefusedWorkingBasket(ctx: CustomerContext, workingBasketId: string): Promise<void> {
    try {
      await this.neighbours.cartPlacementApply.discardWorkingBasket({
        cartId: workingBasketId,
        customerAccountId: ctx.customerAccountId,
      });
    } catch (discardError) {
      this.log?.warn(
        { err: discardError, cartId: workingBasketId },
        '[orders] could not remove the working basket of a refused placement',
      );
    }
  }

  async placeOrder(
    ctx: CustomerContext,
    req: PlaceOrderRequest,
    // `origin` is not on `OrderPlacementPort`: only this module's own admin
    // create path hands one on. It is echoed on `order.created.v1` and read
    // nowhere. `language` (feature 155) is the language the response is
    // answered in, which a minimum refusal names the product in.
    // `lineGrouping` (feature 159, research R-17) is the grouping an
    // administrator laid the order out in — likewise this module's own.
    options?: {
      origin?: OriginReference;
      language?: string | undefined;
      /**
       * Issue #1308 — the buyer request's scope language
       * (`requestScopeLanguage`), which the basket's lines are judged for
       * availability and the order's lines named in. Absent: the channel
       * language `language` names, else the channel's default, as before.
       */
      languageTag?: string | undefined;
      /**
       * Issue #1320 — judge the basket and name the order's lines at the order
       * channel's default language, whatever `language` names: an operator
       * naming the channel is answered in its default language (N2, feature
       * 163), the language this module's admin create wrote the working basket
       * in. `language` still words the messages. `languageTag` wins over it.
       * This module's own admin create path only.
       */
      atChannelDefaultLanguage?: boolean | undefined;
      /**
       * Issue #3346 — the channel language an API request asked for: the one the order
       * records and names its lines and methods in, without judging the lines in it (the
       * API intake judges them at the channel's default). `languageTag` wins over it.
       */
      askedLanguage?: string | undefined;
      /**
       * `specs/202-product-visibility-rules/` FR-091 (Q3 a) — admit every basket line whose
       * product only the channel's website rule leaves out, judged as if it were on the channel
       * (`ProductAvailabilityScope.admitRuleExcluded`). This module's own admin create path only.
       * **Never** a field of `OrderPlaceOptions` / `OrderPlacementPort`, never forwarded by
       * `orderCommandPort.place`, and never derived from `origin`: an impersonating administrator
       * on the buyer checkout acts as the customer (FR-097). Without it, placement admits such a
       * line only when it is bound to the vouched source quote (FR-090).
       */
      admitRuleExcluded?: true | undefined;
      lineGrouping?: OrderLineGroupingInput | undefined;
      /**
       * Issue #169 — the working basket to place from instead of the customer's
       * active basket (admin create, one-click, API intake). Completed against
       * the order, or removed when the placement is refused; the active basket
       * is not read.
       */
      workingBasketId?: string | undefined;
      /**
       * Feature 175 (FR-017) — custom-field values the admin create has
       * ALREADY VALIDATED (`validateAndMerge('order', {}, …)`), stored on the
       * new order over anything carried from a quote request; the on-behalf
       * audit row names their keys (`changedCustomFields`), never the values
       * (`specs/conventions/audit-state.md`). This module's own admin create
       * path only.
       */
      customFieldValues?: Record<string, unknown> | undefined;
      /**
       * Issue #1887 — the API key an integration placed this order with. Set,
       * the placement records `order.place_via_api_key` (its `apiKeyId` and
       * the order's number) and its hook data says `origin: 'api_key'`. This
       * module's own external intake only.
       */
      apiKeyId?: string | undefined;
      /**
       * `specs/186-aggregate-ports/` US11 — what `orderCommandPort.place` adds
       * to the placement's Command: the caller's `source`, recorded in the
       * entry, and the extension input for the `order.place` command hooks.
       * Validated by the port before this method is called.
       */
      caller?: CallerOptions | undefined;
    },
  ): Promise<Order> {
    // Issue #1887 (`specs/186-aggregate-ports/` T099) — the placement is one
    // Command, run through the Command Bus whatever the path: its audit entry,
    // its `order.place` hooks and its outbox rows commit with the order or not
    // at all. The actor is the bus's, from the ambient TenantContext.
    if (!this.commandBus) {
      throw new Error('OrderService: an order placement runs on the Command Bus, and none was supplied.');
    }
    const commandBus = this.commandBus;
    // Who is acting decides the origin, never the entry point: a placement
    // with no buyer, impersonator or API key acting is `integration`.
    const tenant = getTenantContext();
    const origin: OrderPlaceOrigin = orderPlaceOrigin({
      apiKeyId: options?.apiKeyId,
      impersonatorAdminUserId: ctx.impersonatorAdminUserId,
      actor: tenant?.actor,
      impersonation: tenant?.impersonation,
    });
    // Decided before the write: the Command names its entry, its hook data and
    // its outbox row by it, and the write creates the order with it.
    const orderId = randomUUID();
    const workingBasketId = options?.workingBasketId;
    // What this placement announces, emitted once the transaction below has
    // returned (issue #171). The storefront checkout, one-click, external
    // intake and admin create paths all reach this method outside a Command
    // Bus event scope, where `EventBus.emit` runs subscribers at once: emitted
    // from inside the callback, `order.created.v1` reached them before the
    // commit — a subscriber reading on a connection of its own found no order,
    // and a placement that failed afterwards had already been announced, to
    // the webhook bridge among others. Collected rather than wrapped in
    // `EventBus.run`: a nested scope dispatches when it ends, which under a
    // caller's own scope would be earlier than the caller asked for; emitted
    // after the commit, the events join that scope's buffer as before. Since
    // issue #1887 the write runs inside the placement Command's own event
    // scope; these stay out of it, collected here and emitted once
    // `CommandBus.run` returned, so their order and timing are unchanged and
    // `promotion.used.v1` still goes out after the commit.
    const announce: Array<() => void> = [];
    // The basket a placement refused for stale line prices — brought up to date
    // once the transaction has rolled back, below.
    let repriceCartId: string | null = null;
    // An approved cart that was refused while it holds a coupon: the coupon may be what stopped it.
    let couponCartId: string | null = null;
    // The Command's transaction **is** the placement's: `write` runs on the
    // bus's transactional `em`, the `order.place` `beforeCommit` hooks run
    // after it — so they see the usage rows, and a refusal removes them too —
    // and the refusal path below cleans up after a hook's refusal as after any
    // other.
    // Issue #3976 — the statuses of the payment method are resolved before the order is written.
    const paymentChoice = await this.paymentMethodForPlacement(req.paymentMethodId);
    const placeCommand = withCallerOptions(makeOrderPlaceCommand({
      origin,
      orderId,
      write: async (tx) => {
        const org = await this.neighbours.organizationDetails.findById(ctx.organizationId);
        if (!org) throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'Organization not found.');
        // **The service-seam guard. Not dead code — do not delete it.**
        //
        // `POST /api/v1/orders` and the external intake route both refuse a
        // suspended Organization before reaching this method, with
        // `FORBIDDEN` + `organization_cannot_transact` (the code the 062
        // contract and the published integration docs specify). This check is
        // for the callers that reach `placeOrder` *without* passing a route
        // gate, and there are three:
        //
        //   - `quick_order/services/one-click-service.ts` — a live,
        //     storefront-reachable placement endpoint with no transact guard of
        //     its own, so this is the only thing standing between a suspended
        //     Organization and a one-click order;
        //   - `orders/services/order-api-intake-service.ts`;
        //   - `orders/services/order-creation-admin-service.ts`.
        //
        // It keeps `ORGANIZATION_SUSPENDED` deliberately: at this seam the
        // refusal is a statement about the Organization's status, not about the
        // caller's permission — which is also the right reading for an
        // admin-created order, where "forbidden" would be actively misleading.
        //
        // Feature 072 (T141) is what made this worth writing down: until then
        // the test harness never wired the route gate, so the suite reached this
        // branch on the ordinary checkout path and it looked like the main
        // implementation rather than the fallback. It then had no coverage at
        // all, which is issue #64; the branch is exercised by
        // `test/contract/quick_order/one-click-place.test.ts`, through the one
        // caller that can reach it from the storefront.
        if (org.status !== 'active') {
          throw new HttpError(
            423,
            ERROR_CODES.ORGANIZATION_SUSPENDED,
            'Organization is not active; orders cannot be placed.',
          );
        }

        // Resolve the order's sales channel once. Prefer the channel carried on
        // the request (Checkout / admin create); otherwise the platform's
        // **system-default** channel. Used for the basket the order is placed
        // from, candidate warehouses, the channel-level fulfilment setting, and
        // the stamped order channel below, so all four agree. Resolved before the
        // basket is read, because the basket is the one of this channel
        // (`specs/154-sales-channel-access/`).
        //
        // Issue #85 — the fallback used to be `findOne(SalesChannel, { status:
        // 'active' })`: an arbitrary active row, ordered by nothing, read from
        // the legacy `status` column rather than from the flag that actually
        // names the default. Which channel an order recorded therefore depended
        // on Postgres' row order, and moving the flag changed nothing. The flag
        // is the platform's one answer to "which channel, when nobody said"
        // (D-47), and since D-51 an operator can move it, so the lookup has to
        // follow it. Read inside the transaction rather than through the
        // resolver's cache so the three uses below see one consistent snapshot.
        //
        // The fallback is not an existence check on a named id. Admin create
        // refuses an unknown channel upstream (`order-creation-admin-service.ts`);
        // the storefront route and one-click pass the request's resolved channel,
        // and the API-key intake the key's bound one. So it is reached by a
        // caller that names no channel, or by one that resolves its channel
        // itself.
        const orderChannel =
          (req.salesChannelId
            ? await tx.findOne(SalesChannel, { id: req.salesChannelId })
            : null) ?? (await tx.findOne(SalesChannel, { systemDefault: true }));
        // An order records the channel it was placed through; there is no honest
        // value for "none" in a `not null` column other code joins on. D-47's
        // invariant says this cannot happen after boot — so say so, rather than
        // persisting the `randomUUID()` that used to stand here (issue #85).
        if (orderChannel === null) throw new NoSystemDefaultChannel();
        const orderCurrency = orderChannel.defaultCurrency;

        // The basket, read on **this** transaction through the port `carts`
        // publishes for placement (feature 080, T048). It is the same
        // `EntityManager` the completion below writes on, which is the whole
        // content of the seam: a read on a second one would put a commit boundary
        // between the totals this method quotes and the basket it clears.
        //
        // The basket is the customer's basket **of this order's channel**: a
        // customer holds one per channel, created and priced on the channel it is
        // used on (`specs/154-sales-channel-access/`, contracts/basket-attribution.md
        // §4).
        //
        // Issue #169 — or the working basket the caller wrote this order's lines
        // into, when it names one: the customer's active basket is then not read,
        // and so not completed either.
        const basketCtx = {
          customerAccountId: ctx.customerAccountId,
          // `null` for the reason `previewTotal` states above: the query this
          // replaces filtered on the customer account and the status alone.
          organizationId: null,
          salesChannelId: orderChannel.id,
        };
        const basket = workingBasketId
          ? await this.neighbours.cartPlacementApply.readWorkingForPlacement(tx, { ...basketCtx, cartId: workingBasketId })
          : await this.neighbours.cartPlacementApply.readActiveForPlacement(tx, basketCtx);
        const cart = basket?.cart ?? null;
        const items = basket?.items ?? [];
        if (!basket || !cart || items.length === 0) {
          throw new HttpError(409, ERROR_CODES.CART_EMPTY, 'Cart is empty.');
        }
        assertCartOfOrganization(cart, ctx.organizationId);
        // Defence in depth: by construction the read above answers this channel's
        // basket, so this refuses only a basket handed over from elsewhere. Its
        // assortment, its line prices and its promotions were all answered for
        // the channel it records; placed on another one it would carry them as
        // they are. Refused rather than repriced — a silent price change at
        // placement is what the price check below refuses as well — inside the
        // transaction and before anything is reserved or written, so the basket
        // survives.
        if (cart.salesChannelId !== orderChannel.id) {
          throw new HttpError(
            422,
            ERROR_CODES.ORDER_SALES_CHANNEL_MISMATCH,
            'The basket belongs to a different sales channel than this order.',
            { cartSalesChannelId: cart.salesChannelId, requestSalesChannelId: orderChannel.id },
          );
        }

        // Issue #648 — a basket its Organization's cart-approval policy applies to
        // is ordered only once approved. `carts` judges it (the policy, the
        // self-approval exemption of the Organization administrator, the basket's
        // approval state); a refusal lands here, before anything is reserved or
        // written, so the basket survives as it was. A working basket is exempt:
        // its lines are an administrator's, an API client's or a one-click buy's,
        // never the member's basket the approval was asked for. An approval covers
        // the lines and the payer it was given for, so `carts` compares them on
        // this transaction — the basket this placement holds.
        // Within the Organization's approval limit nobody has to approve it, and the
        // cart's history says so once the order closes it.
        const approval = workingBasketId
          ? null
          : await this.neighbours.cartPlacementApply.judgeApproval(
              {
                cart,
                organizationId: ctx.organizationId,
                // The placer's own role, only for the placer's own basket (FR-080).
                ...(ctx.organizationRoleId && cart.customerAccountId === ctx.customerAccountId
                  ? { organizationRoleId: ctx.organizationRoleId }
                  : {}),
              },
              tx,
            );
        if (approval?.awaits) {
          if (cart.approvalStatus === 'approved' && cart.appliedPromotionCode) couponCartId = cart.id;
          throw cartApprovalRequired(cart);
        }

        // Feature 155 (FR-008, FR-036, FR-037; research R19; threats F2, F3) —
        // the basket's order minimums, judged here, inside the transaction and
        // **before the first side effect**: before the value gate, the business
        // id, any stock reservation and the credit reservation. Every caller of
        // this method — checkout, one-click, admin create, API intake and a
        // direct `OrderPlacementPort` call — passes through it, so no path can
        // place a basket another path let below a minimum.
        //
        // The quote source, vouched under its lock (lock order: see
        // `#vouchedQuoteRequestSource`), whose answer is the exemption decision
        // here, the stamp below and (spec 202) which lines a rule-excluded
        // product is kept on; then one read of the basket's products (and their
        // packaging units), reused below for the totals and the line snapshots;
        // then the evaluation. A line whose product record is gone refuses the
        // placement (FR-037, fail-closed). Nothing has been written, so the
        // rollback releases the lock and leaves the basket as it was.
        //
        // Issue #1308 — at the request's scope language when the caller hands it
        // over (one-click: the language its basket add judged the line in), so a
        // line admitted there is not refused here for being off in the channel's
        // default; otherwise at the one the message language names, as before.
        // Issue #1320 — admin create asks for the channel's default (N2), the
        // language its basket add judged the lines in.
        const orderLanguage = resolveScopeLanguage(
          {
            id: orderChannel.id,
            languages: orderChannel.languages,
            defaultLanguage: orderChannel.defaultLanguage,
          },
          options?.languageTag ?? (options?.atChannelDefaultLanguage ? undefined : options?.language),
        );
        // Issue #3346 — the language the order is placed in: recorded on it, and the one its
        // products' and methods' names are stored in. The storefront request's; without one (an
        // operator, an API key that asks for none, a job) the buyer's account language when the
        // channel offers it, else the channel's default. Not always the language above, which the
        // lines are judged in: an operator's order is judged at the channel's default (N2).
        const placedLanguage = options?.languageTag
          ? orderLanguage
          : (options?.askedLanguage ??
            accountMessageLanguage(
              orderChannel,
              (await this.neighbours.customerAccountRead.findById(ctx.customerAccountId))?.preferredLanguage,
            ));
        //
        // `specs/202-product-visibility-rules/` FR-090 — the quote source is vouched **before** the
        // catalogue read, because the vouched quote decides which lines that read admits: a product
        // only the channel's website rule leaves out is kept on a line bound to the vouched quote
        // (`quoteBoundProductIds`), and on every line of an admin create (FR-091). The vouch needs
        // only the basket's lines, and the reads it now precedes take no lock (see
        // `#vouchedQuoteRequestSource`), so the lock order is unchanged.
        //
        // `specs/219-quote-base-document/` (FR-056, research R-06) — **one** lock call, before any
        // quote is read: the distinct, sorted set of the basket's mark and every quote a line relies
        // on. A share that closes a quote takes the same lock (`lockForSupersession`) before its row
        // locks, so a closure and a placement at that quote's prices take turns; sorted, so two
        // baskets with crossed marks and lines cannot deadlock. An ordinary basket takes none.
        await lockQuoteSources(tx, quoteIdsToLock(cart, items));
        const quoteSource = await this.#vouchedQuoteRequestSource(
          tx,
          ctx.organizationId,
          cart.sourceQuoteRequestId,
          items,
        );
        const catalogue = await readBasketCatalogue(this.neighbours.catalogProductRead, items, (products) =>
          availableOnly(this.neighbours.catalogProductAvailability, products, {
            channelId: orderChannel.id,
            languageCode: orderLanguage,
            organizationId: ctx.organizationId,
            admitRuleExcludedIds: options?.admitRuleExcluded
              ? new Set(items.map((item) => item.productId))
              : quoteBoundProductIds(items, quoteSource.sourceQuoteRequestId),
          }),
        );
        const productById = new Map(catalogue.products.map((p) => [p.id, p]));
        // Feature 174 (FR-030, FR-032) — the names the order's lines snapshot, at the order's
        // (channel, language): C×L → C → Global. Read once, never re-resolved afterwards.
        const namesAtOrder = await this.#namesAt(
          catalogue.products.map((p) => p.id),
          orderChannel.id,
          placedLanguage,
        );
        // Issue #2556 — the same names in the channel's other languages, frozen beside them, and
        // the packaging units'.
        const channelLanguages = [...new Set([...orderChannel.languages, orderChannel.defaultLanguage])];
        const unitIds = [...new Set(items.flatMap((item) => item.packagingUnitId ?? []))];
        const unitNamesByLanguage = new Map<string, ReadonlyMap<string, string | null>>();
        const namesByLanguage = new Map<string, ReadonlyMap<string, string>>();
        for (const language of channelLanguages) {
          if (unitIds.length > 0) {
            unitNamesByLanguage.set(
              language,
              await this.neighbours.catalogProductAvailability.effectivePackagingUnitNames(unitIds, {
                channelId: orderChannel.id,
                languageCode: language,
              }),
            );
          }
          namesByLanguage.set(
            language,
            language === placedLanguage
              ? namesAtOrder
              : await this.#namesAt(catalogue.products.map((p) => p.id), orderChannel.id, language),
          );
        }
        // Issue #167 — owner ruling of 2026-11-02: a basket priced at a quote
        // whose validity has ended cannot be ordered; a new quote must be issued.
        // Before the minimums, because it is the buyer's real obstacle: a lapsed
        // quote also costs its lines their exemption, and "below the minimum"
        // would send them to fix a quantity rather than ask for a new quote.
        // Still before the first side effect, so the basket survives as it was.
        const quoteCommitment = await this.#quoteCommitmentRefusal(
          ctx.organizationId,
          cart,
          items,
          quoteSource.quoteRequest,
        );
        if (quoteCommitment !== null) throw quoteCommitmentEnded(quoteCommitment);

        // Issue #3558 — the last word on a line's variant, for every way in and for lines stored
        // before the ways in asked. A line sold at a quote's price is the seller's to complete.
        await refuseLinesWithoutVariant(this.neighbours.catalogProductRead, items, productById);
        // Beside the product's names: the variant's SKU and label as the buyer reads them now.
        const variantById = await variantSnapshots(
          this.neighbours.catalogProductRead,
          items.flatMap((item) => item.variantId ?? []),
          placedLanguage,
          channelLanguages,
        );

        // `specs/182-related-payers/` — a named payer is vouched for inside this
        // transaction (FR-068: nothing is reserved or written before), and its billing
        // address comes from the payer, through the policy port (FR-063).
        //
        // Issue #3309 — an order placed from a quote is paid by the payer the quote names. A
        // payer it names that cannot pay now stops the order, and is said before a mismatch:
        // reloading the checkout would not help that buyer.
        const quotePayer = quotePayerOf(quoteSource);
        if (quotePayer) {
          const refusal = await this.#quotePayerRefusal(ctx, quotePayer, orderChannel.id, cart, tx);
          if (refusal !== null || !namesQuotePayer(quotePayer, req.payerOrganizationId)) {
            throw quotePayerNotUsable(refusal ?? 'mismatch');
          }
        }
        const payer = req.payerOrganizationId
          ? await this.#vouchPayer(ctx, req.payerOrganizationId, req.billingAddressId, orderChannel.id, cart, tx)
          : null;
        assertCartContextNamed(cart, req.payerOrganizationId);
        const [delivery, ownBilling] = await Promise.all([
          this.neighbours.addressRead.findById(ctx.organizationId, req.deliveryAddressId, {
            liveOnly: true,
          }),
          payer
            ? Promise.resolve(null)
            : this.neighbours.addressRead.findById(ctx.organizationId, req.billingAddressId, {
                liveOnly: true,
              }),
        ]);
        const billing = payer ? payer.billing : ownBilling;
        if (!delivery || !billing) {
          throw new HttpError(403, ERROR_CODES.ADDRESS_NOT_OWNED, 'Address does not belong to the caller organization.');
        }
        assertBillingTaxId(org, req, payer !== null, billing.country);

        // The Organization's method allow-lists. The storefront catalogues list
        // only the allowed methods; this is the refusal behind that listing, for
        // every surface that places through here, against the Organization in
        // `ctx` — the one the caller resolved, never one a request named. Before
        // anything is written: the basket has only been read so far. No caller
        // is exempt — an administrator placing on a customer's behalf included.
        // With a payer, the payment method is the payer's to allow (FR-066).
        if (payer) {
          await this.#assertMethodsAllowedForPayer(ctx, payer, req);
        } else {
          await this.assertMethodsAllowedForOrganization({
            organizationId: ctx.organizationId,
            deliveryMethodId: req.deliveryMethodId,
            paymentMethodId: req.paymentMethodId,
          });
        }

        const deliveryMethod = await this.activeDeliveryMethod(req.deliveryMethodId);
        if (!deliveryMethod) throw deliveryMethodNotActive(req.deliveryMethodId);
        if ('error' in paymentChoice) throw paymentChoice.error;
        if (paymentChoice.method === null) throw paymentMethodNotActive(req.paymentMethodId);
        const { method: paymentMethod, pending: pendingStatus, settled: settledStatus } = paymentChoice;
        // Feature 034 (US4/FR-015) — re-validate the selected method's adapter at
        // submit using the surface-appropriate validator. Admin (impersonated)
        // submissions use validateUseOnAdmin; customer submissions use
        // validateUseOnStorefront. A stale/ineligible selection is rejected.
        await this.assertPaymentMethodUsable(ctx, paymentMethod, req.salesChannelId ?? null);
        // Feature 035 (FR-014/FR-015) — same re-validation for the shipping method.
        await this.assertShippingMethodUsable(ctx, deliveryMethod, req.salesChannelId ?? null);


        // Both chosen methods must be offered in the channel this order records.
        // The storefront catalogues list only such methods; this is the refusal
        // behind the listing, for a client that sends an id the catalogue never
        // showed it. Before any stock is reserved — see `method-channel-gate.ts`.
        await assertMethodsOfferedInChannel(this.neighbours, {
          salesChannelId: orderChannel.id,
          deliveryMethodId: deliveryMethod.id,
          paymentMethodId: paymentMethod.id,
        });
        assertDeliveryCurrency(orderCurrency, deliveryMethod.currency, items);

        assertBasketMeetsMinimums(
          evaluateBasketMinimums(cart, items, catalogue, quoteSource.honoursExemptions),
          (productId) => this.#productName(productById, productId, namesAtOrder),
        );

        // Confirm the stored prices on the placement transaction before using
        // them. A buyer reviews refreshed prices after rollback; a working
        // basket is discarded instead.
        const priceDrift = await this.neighbours.cartPlacementApply.findPriceDrift(tx, {
          cartId: cart.id,
          organizationId: ctx.organizationId,
        });
        if (priceDrift.length > 0) {
          if (!workingBasketId) repriceCartId = cart.id;
          throw cartPriceChanged(priceDrift);
        }
        assertLineCurrencies(orderCurrency, items);
        assertPaymentSurchargeCurrency(paymentMethod, orderCurrency, items);

        // Feature 038 (FR-035) — 0 or a resolver failure means no minimum value.
        if (this.resolveMinOrderValue) {
          const min = await this.resolveMinOrderValue(req.salesChannelId ?? null).catch(() => 0);
          if (min > 0) {
            const cartSubtotal = moneySum(items.map((it) => lineAmountHalfUp(it.unitPrice, it.quantity)));
            if (compareDecimals(cartSubtotal, min) < 0) {
              // Issue #86 — use two-decimal strings so translated messages retain trailing zeroes.
              const minimum = roundHalfUp(min);
              throw new HttpError(
                422,
                ERROR_CODES.ORDER_BELOW_MINIMUM_VALUE,
                `Order total ${cartSubtotal} is below the minimum ${minimum} for this sales channel.`,
                { minimum, subtotal: cartSubtotal, currency: orderCurrency },
              );
            }
          }
        }

        // Reserve stock — feature 010 / US7 strategy-driven multi-warehouse
        // allocation (T079). Replaces the foundation 001 single-bucket
        // reserve.
        //
        // Pipeline per line:
        //   1. Resolve the effective fulfilment strategy through
        //      `inventoryFulfilmentPlanningPort`: product override
        //      (`product.fulfilmentStrategy`) wins over the organization's,
        //      which wins over the channel setting and the platform default.
        //   2. Snapshot `available = onHand - reserved` for every
        //      candidate warehouse for the channel under PESSIMISTIC_WRITE
        //      so concurrent placers can't double-allocate — once, for the
        //      whole basket, before the first line is planned (issue #2898).
        //   3. Ask the same port for the allocation plan.
        //   4. If `ok=false`, raise 409 STOCK_UNAVAILABLE unless the
        //      product allows backorder.
        //   5. Increment `reserved` per allocation and stash the plan;
        //      `stock_allocations` rows are written after order items
        //      are persisted (stock_allocations_order_item_fk).
        //
        // **Presence is decided here, once, and the block is skipped whole**
        // (D-94.4, issue #188). `inventory` is declared `degrades-without` with
        // `whenAbsent: 'orders are placed without reserving stock'`, and this is
        // the check that declaration obliges. Until it existed, `inventory`
        // appeared nowhere in this module's manifest while every placement
        // locked `stock_levels`, incremented `reserved` and inserted
        // `stock_allocations` rows — so an operator who switched the module off
        // lost the stock screens and the storefront figure and kept every write
        // underneath them. Asked at the placement rather than at composition,
        // because an operator may flip the module between two orders.
        const inventory = this.neighbours.inventory();

        // One entry per item index, lining up with the OrderItems array created
        // below. `null` means the item is unmanaged and skips the
        // `stock_allocations` write entirely; a **short** array — which is what
        // an absent `inventory` leaves — means no line reserves anything, and
        // the write loop below reads `undefined` for every index and skips.
        const allocationPlan: Array<
          | null
          | Array<{ warehouseId: string; quantity: number; isBackorder: boolean }>
        > = [];

        if (inventory !== null) {
          const channelForStock = orderChannel;

          // Sales-channel + platform-default layer of the fulfilment-strategy
          // precedence chain, resolved once (org + product layers are applied
          // per-line below). Resolver failures degrade to the manifest default.
          const channelStrategyId = channelForStock.id;
          const channelDefault = {
            strategy: this.resolveChannelFulfilmentStrategy
              ? await this.resolveChannelFulfilmentStrategy(channelStrategyId).catch(
                  () => 'default_first' as FulfilmentStrategy,
                )
              : ('default_first' as FulfilmentStrategy),
            warehouseOrder: this.resolveChannelFulfilmentWarehouseOrder
              ? await this.resolveChannelFulfilmentWarehouseOrder(channelStrategyId).catch(() => [])
              : [],
          };

          // Global backorder gate (inventory.allow_negative_stock). When off, a
          // product's per-product backorder flag is ignored below. Resolver
          // failures degrade to off (safest: never silently oversell).
          const allowNegativeStock = this.resolveChannelAllowNegativeStock
            ? await this.resolveChannelAllowNegativeStock(channelStrategyId).catch(() => false)
            : false;

          // Candidate warehouses for the channel, from their owner (D-94.4).
          // This was a knex join over `warehouse_channel_assignments` and
          // `warehouses` written here, plus a default-warehouse fallback spelled
          // out of a UUID constant imported from `inventory`'s entity file. Both
          // are inside the port now, where the tables live.
          //
          // Note which port method this is **not**: `candidatesFor` answers the
          // richer question, and answers it through `inventory`'s own
          // `EntityManager` — so it neither takes nor holds the
          // `PESSIMISTIC_WRITE` below, which is the whole reason the reservation
          // stays here (test/contract/orders/place-stock-race.test.ts).
          //
          // Issue #3840 — narrowed to the warehouses assigned to the Organization the
          // order is for. Every way of placing an order comes through here, an
          // administrator's included, as with the payment and delivery allow-lists.
          const candidateWarehouses = await inventory.stockRead.listOrderWarehouses(
            channelForStock.id,
            ctx.organizationId,
          );

          // Load product flags + strategy overrides.
          const orderProductIds = Array.from(new Set(items.map((i) => i.productId)));
          const orderProducts = orderProductIds.length
            ? await this.neighbours.catalogProductRead.findByIds(orderProductIds)
            : [];
          const productFlagsById = new Map(
            orderProducts.map((p) => [
              p.id,
              {
                manageStock: p.manageStock ?? true,
                backorderEnabled: p.backorderEnabled ?? false,
                fulfilmentStrategy: p.fulfilmentStrategy ?? null,
                fulfilmentStrategyWarehouseOrder: p.fulfilmentStrategyWarehouseOrder ?? null,
                sku: p.sku,
                // Feature 174 (FR-030) — a stock refusal names the product as the order does.
                name: namesAtOrder.get(p.id) || p.name,
              },
            ]),
          );

          // Lock order (`specs/219-erp-stock-sync/`, issue #2898): every stock
          // row this placement can take is locked first, in **one** read,
          // ascending by (product, variant, warehouse) — the order a stock
          // synchronisation's completion and a cancellation's release take
          // `stock_levels` rows in, so a basket whose lines run opposite to
          // those rows' order cannot deadlock with either. The read is taken by
          // the module that owns `stock_levels`, on **this** transaction's
          // `EntityManager`, so every lock is held until the order commits
          // (feature 080, T048; D-169); what comes back is a record per line
          // and warehouse, never a managed row (D-77's first narrowing).
          // Unmanaged lines (FR-022) are not named, so they lock nothing.
          const managedLines = new Map<string, { productId: string; variantId: string | null }>();
          for (const item of items) {
            const flags = productFlagsById.get(item.productId);
            if (flags && !flags.manageStock) continue;
            const variantId = item.variantId ?? null;
            managedLines.set(stockLineKey(item.productId, variantId), { productId: item.productId, variantId });
          }
          const lockedStock =
            managedLines.size === 0
              ? []
              : await inventory.reservationApply.lockStockForPlacement(tx, {
                  lines: [...managedLines.values()],
                  warehouseIds: candidateWarehouses.map((row) => row.warehouseId),
                });
          // What each line may still take from each warehouse. Read once, so the
          // loop below takes every line's allocations off it as it goes: a
          // second line of the same product and variant plans against what the
          // first one left, exactly as it did when each line re-read its rows
          // after the one before had raised `reserved`.
          const availableByStockKey = new Map(
            lockedStock.map((row) => [
              stockLevelKey(row.productId, row.stockVariantId === undefined ? row.variantId : row.stockVariantId, row.warehouseId),
              row.available,
            ]),
          );

          // Issue #3558 — which row each line draws on, as `inventory` answered it.
          // Variants that share their product's stock are planned against one figure.
          const stockVariantByLine = new Map(
            lockedStock.map((row) => [
              stockLineKey(row.productId, row.variantId),
              row.stockVariantId === undefined ? row.variantId : row.stockVariantId,
            ]),
          );

          for (const item of items) {
            const flags = productFlagsById.get(item.productId);
            if (flags && !flags.manageStock) {
              // FR-022 — unmanaged stock: never reserve, never reject.
              allocationPlan.push(null);
              continue;
            }

            const variantId = item.variantId ?? null;
            const stockVariantId = stockVariantByLine.get(stockLineKey(item.productId, variantId)) ?? null;
            const candidates = candidateWarehouses.map((row) => ({
              warehouseId: row.warehouseId,
              warehouseCode: row.warehouseCode,
              isDefault: row.isDefault,
              available: availableByStockKey.get(stockLevelKey(item.productId, stockVariantId, row.warehouseId)) ?? 0,
            }));

            // Precedence: Product → Organization → Sales Channel → platform default.
            const { strategy, warehouseOrder } = inventory.planning.resolveEffectiveStrategy(
              {
                strategy: flags?.fulfilmentStrategy ?? null,
                warehouseOrder: flags?.fulfilmentStrategyWarehouseOrder ?? null,
              },
              {
                strategy: org.fulfilmentStrategy ?? null,
                warehouseOrder: org.fulfilmentStrategyWarehouseOrder ?? null,
              },
              channelDefault,
            );

            const outcome = inventory.planning.planAllocations({
              quantity: item.quantity,
              candidateWarehouses: candidates.map((c) => ({
                warehouseId: c.warehouseId,
                warehouseCode: c.warehouseCode,
                available: c.available,
                isDefault: c.isDefault,
              })),
              strategy,
              warehouseOrder,
              backorderEnabled: mayOrderBelowZero(flags, allowNegativeStock),
            });

            if (!outcome.ok) {
              throw new HttpError(
                409,
                ERROR_CODES.STOCK_UNAVAILABLE,
                `Insufficient stock for product ${item.productId}.`,
                // Issue #86 — which line to change, in the terms the buyer
                // ordered it in: the product as the order line would have
                // snapshotted it, and the quantity asked for. `productId` is the
                // message's own figure, kept for a client.
                //
                // **How many are left is deliberately not here.** The storefront
                // shows an exact figure only in the `exact` stock display mode
                // (`exactOnHand` is `null` in `band` and `available_or_not`), and
                // a refusal naming the available quantity would hand every buyer
                // the number those modes withhold — one order of 100000 pieces
                // would read a competitor's stock level out of any shop.
                {
                  productId: item.productId,
                  sku: flags?.sku ?? '',
                  // The line's own variant, so a client can name the line the buyer has to change.
                  variantId,
                  productName: flags?.name || flags?.sku || item.productId,
                  requestedQuantity: item.quantity,
                  // Issue #3840 — an administrator learns that the Organization's warehouse
                  // list is the reason; the buyer is refused as for any product out of stock.
                  // Only that list can leave no candidate: the channel always has one.
                  ...(candidateWarehouses.length === 0 && ctx.impersonatorAdminUserId
                    ? { code: NO_WAREHOUSE_FOR_ORGANIZATION }
                    : {}),
                },
              );
            }

            // Apply the plan, on the same transaction that took the lock: the
            // `reserved` increment, and a fresh row where the line had none in a
            // warehouse it is being allocated to. Both statements are written by
            // the module that owns `stock_levels` (feature 080, T048) — this one
            // used to reach for `StockLevel` and do them itself.
            const allocationsForLine = outcome.allocations
              .filter((allocation) =>
                candidates.some((c) => c.warehouseId === allocation.warehouseId),
              )
              .map((allocation) => ({
                warehouseId: allocation.warehouseId,
                quantity: allocation.quantity,
                isBackorder: allocation.isBackorder,
              }));
            await inventory.reservationApply.reserveForPlacement(tx, {
              productId: item.productId,
              variantId,
              allocations: allocationsForLine,
            });
            for (const allocation of allocationsForLine) {
              const key = stockLevelKey(item.productId, stockVariantId, allocation.warehouseId);
              availableByStockKey.set(key, (availableByStockKey.get(key) ?? 0) - allocation.quantity);
            }
            allocationPlan.push(allocationsForLine);
          }
        }

        // Resolved once and used twice: the promotion engine's audience filter
        // inside the totals below, and the redemption row `finalizeUsage` writes.
        // FR-112 — on the payer's terms, the payer and its group (`specs/182-related-payers/`).
        const promotionBuyer = await this.#promotionBuyer(ctx, org, payer);
        const customerGroupId = promotionBuyer.customerGroupId;

        // All monetary math (subtotal, per-product VAT, delivery, surcharge,
        // promotion discount) runs through one shared computation so the storefront
        // preview endpoint and order placement can never drift.
        const totalsInput: Parameters<OrderService['computeMonetaryTotals']>[0] = {
          items,
          productById,
          // FR-064 — with a payer, its VAT status and its billing address's country.
          vatStatus: (payer?.organization ?? org).vatStatus ?? 'vat_payer',
          taxCountry: billing.country ?? delivery.country ?? null,
          deliveryCost: deliveryMethod.cost,
          paymentSurcharge: paymentMethod.additionalPrice ?? '0',
          currency: orderCurrency,
          appliedPromotionCode: cart.appliedPromotionCode ?? null,
          salesChannelId: cart.salesChannelId ?? null,
          organizationId: promotionBuyer.organizationId,
          customerGroupId,
          customerAccountId: ctx.customerAccountId,
        };
        const { money, currency, appliedPromotionCode, appliedPromotions } =
          await this.computeMonetaryTotals(totalsInput);
        // Issue #3638 — the buyer's own basket is never ordered at a total its page did not show. A
        // coupon that took part counts; one that did not is judged by the basket's owner.
        const couponCode = workingBasketId ? null : (cart.appliedPromotionCode ?? null);
        if (couponCode !== null && !appliedPromotions.some((ap) => ap.couponId)) {
          const unusable = await this.neighbours.cartPlacementApply.unusableCoupon(tx, { cartId: cart.id });
          if (unusable) {
            couponCartId = cart.id;
            throw couponRemoved(cart.id, unusable, { total: money.total, currency });
          }
        }
        assertTotalAsShown(req.expectedTotal, { total: money.total, currency }, cart.id);
        const total = Number(money.total);
        // Issue #3575 — an order with nothing to pay is settled here: no adapter is asked, no
        // credit is drawn, and it stands where a payment would have moved it.
        const nothingToPay = compareDecimals(money.total, 0) === 0;
        if (nothingToPay && settledStatus === undefined) {
          this.log?.warn(
            { from: pendingStatus, to: paymentMethod.statusOnSuccess },
            'orders: an order with nothing to pay keeps its pending status; the lifecycle has no way to the success status',
          );
        }
        // Issue #3976 — read again when the order is written, so a status deleted meanwhile is not used.
        const placedStatus = await this.placeableStatus(
          tx,
          nothingToPay ? (settledStatus ?? pendingStatus) : pendingStatus,
        );

        // Sales channel — resolved once above (request channel preferred, the
        // system default otherwise) so the stamped channel matches the one used
        // for stock candidates and the channel-level fulfilment setting.
        const channel = orderChannel;

        // Feature 036 — customer-facing business Order ID, generated from the
        // monotonic sequence + the channel-scoped prefix/suffix settings. Falls
        // back to the entity's placeholder default when the generator is not
        // wired (legacy compositions / unit tests). Always a real channel id
        // now: an order placed without an explicit channel gets the default
        // channel's configured numbering rather than the platform-wide one.
        const businessId = this.businessId
          ? await this.businessId.generate(tx, channel.id)
          : undefined;

        // Vouched once, at the top of the transaction under the request's lock.
        const { sourceQuoteRequestId } = quoteSource;

        // Feature 162 (US1; research R-7) — the vouched request's custom-field
        // values its definitions carry to Orders, read now, under the same lock.
        // Only empty fields are filled (a new Order has none) and nothing here can
        // refuse the placement: a value that cannot be carried is skipped and
        // named in a system note below. The carried bag is not run through
        // `validateAndMerge` — an unrelated required field must not fail checkout.
        const carry =
          sourceQuoteRequestId !== null && quoteSource.quoteRequest !== null
            ? await this.neighbours.customFieldCarry().plan({
                sourceType: 'quote_request',
                targetType: 'order',
                sourceValues: quoteSource.quoteRequest.customFieldValues,
                targetValues: {},
              })
            : null;

        // Defaulted from the Organization; the buyer may override either at checkout for this order
        // only. A personal Organization contributes no default (issue #759).
        const billingCompany = billingCompanyData(
          org,
          req,
          payer ? { name: payer.usable.payerName, taxId: payer.usable.payerTaxId } : null,
        );

        const order = tx.create(Order, {
          id: orderId,
          organizationId: ctx.organizationId,
          placedByCustomerAccountId: ctx.customerAccountId,
          salesChannelId: channel.id,
          language: placedLanguage,
          // In the row the transaction commits, so every subscriber of
          // `order.created.v1` that re-reads the Order after the commit — the
          // quote desk's completion and CRM's linking both do — sees it at the
          // moment it first sees the Order at all.
          ...(sourceQuoteRequestId ? { sourceQuoteRequestId } : {}),
          ...(businessId ? { businessId } : {}),
          deliveryAddress: {
            recipientName: delivery.recipientName,
            street: delivery.street,
            city: delivery.city,
            postalCode: delivery.postalCode,
            country: delivery.country,
            phone: delivery.phone ?? null,
          },
          billingAddress: {
            recipientName: billing.recipientName,
            street: billing.street,
            city: billing.city,
            postalCode: billing.postalCode,
            country: billing.country,
            phone: billing.phone ?? null,
            ...billingCompany,
          },
          placedByPersonalAccount: org.isPersonal,
          placedWithTaxId: Boolean(billingCompany.taxId),
          // `specs/182-related-payers/` (FR-067) — the payer, as order data.
          ...(payer
            ? {
                payerOrganizationId: payer.usable.payerOrganizationId,
                payerLinkId: payer.usable.linkId,
                payerTerms: payer.usable.commercialTerms,
                payerSnapshot: {
                  organizationId: payer.usable.payerOrganizationId,
                  name: payer.usable.payerName,
                  taxId: payer.usable.payerTaxId,
                  vatStatus: payer.organization.vatStatus,
                  billingAddress: {
                    recipientName: billing.recipientName,
                    street: billing.street,
                    city: billing.city,
                    postalCode: billing.postalCode,
                    country: billing.country,
                    phone: billing.phone ?? null,
                  },
                },
              }
            : {}),
          ...(req.deliveryPoint
            ? {
                deliveryPointSnapshot: {
                  provider: req.deliveryPoint.provider,
                  pointId: req.deliveryPoint.pointId,
                  ...(req.deliveryPoint.label ? { label: req.deliveryPoint.label } : {}),
                  ...(req.deliveryPoint.address ? { address: req.deliveryPoint.address } : {}),
                },
              }
            : {}),
          deliveryMethodId: deliveryMethod.id,
          deliveryMethodSnapshot: {
            code: deliveryMethod.code,
            name: pickMethodName(deliveryMethod.name, placedLanguage),
            cost: Number(deliveryMethod.cost),
          },
          paymentMethodId: paymentMethod.id,
          paymentMethodSnapshot: {
            code: paymentMethod.code,
            name: pickMethodName(paymentMethod.name, placedLanguage),
            names: Object.fromEntries(
              channelLanguages.map((language) => [language, pickMethodName(paymentMethod.name, language)]),
            ),
            kind: paymentMethod.kind,
            adapter: paymentMethod.adapter,
            additionalPrice: Number(money.paymentSurcharge),
          },
          // Feature 034 — the method's statusOnPending drives the initial order
          // status (validated against the configured graph, issue #3976; falls
          // back to the entity default 'new' otherwise).
          status: placedStatus,
          ...(nothingToPay ? { paymentStatus: 'paid' as const } : {}),
          ...(placedStatus === ORDER_STATUS_COMPLETED ? { completedAt: new Date() } : {}),
          subtotal: money.subtotal,
          taxTotal: money.taxTotal,
          deliveryTotal: money.deliveryTotal,
          // Feature 036 (US3) — coupon discount recomputed above.
          discountTotal: money.discountTotal,
          ...(appliedPromotionCode ? { promotionCode: appliedPromotionCode } : {}),
          total: money.total,
          currency,
          ...(req.customerNote ? { customerNote: req.customerNote } : {}),
          ...(req.shippingAdapterData
            ? { shippingAdapterData: req.shippingAdapterData }
            : {}),
          ...(ctx.impersonatorAdminUserId
            ? { placedOnBehalfByAdminUserId: ctx.impersonatorAdminUserId }
            : {}),
          placedAt: new Date(),
          // Issue #277 — this order owes exactly one GA4 `purchase` conversion,
          // from the moment it exists. Set inside the placement transaction
          // rather than from a listener afterwards, so a placement that rolls
          // back leaves no order owing a conversion nobody can report, and so
          // the flag cannot be lost to a failure between the commit and a
          // second write. The column's `false` default is the opposite answer
          // on purpose, and only for rows that predate it — see the migration.
          purchaseConversionOwed: true,
          // Issue #417 — placed under the per-rate VAT method.
          // Issue #904 — with delivery and the surcharge at the goods' rates, as
          // `chargeLines` splits them.
          vatMethod: 'per_rate_discount',
          chargeLines: money.chargeLines,
          ...(carry && carry.carried.length > 0 ? { customFieldValues: { ...carry.values } } : {}),
          ...(options?.customFieldValues
            ? { customFieldValues: { ...(carry?.values ?? {}), ...options.customFieldValues } }
            : {}),
        });
        await tx.persist(order).flush();

        // Feature 162 (FR-010a) — what could not be carried, as one internal,
        // author-less, non-notifying note in this transaction.
        if (carry && carry.skipped.length > 0 && quoteSource.quoteRequest) {
          buildCarrySkipNote(tx, {
            orderId: order.id,
            source: {
              entityType: 'quote_request',
              recordId: quoteSource.quoteRequest.id,
              reference: quoteSource.quoteRequest.businessId,
            },
            skipped: carry.skipped,
          });
          await tx.flush();
        }

        // Feature 045 (US2) — stamp the per-promotion discount breakdown.
        for (const ap of appliedPromotions) {
          tx.persist(
            tx.create(OrderAppliedPromotion, {
              orderId: order.id,
              promotionId: ap.promotionId,
              couponId: ap.couponId ?? null,
              amount: roundHalfUp(ap.amount),
              currency,
            }),
          );
        }
        if (appliedPromotions.length > 0) await tx.flush();

        // Feature 045 (US5) — atomically finalize usage inside this tx; a cap hit
        // throws 409 and rolls the whole placement back (race-safe, SC-005).
        if (this.promotionUsageFinalizer && appliedPromotions.length > 0) {
          await this.promotionUsageFinalizer.finalizeUsage(tx, {
            orderId: order.id,
            currency,
            ctx: {
              organizationId: promotionBuyer.organizationId,
              customerAccountId: ctx.customerAccountId,
              customerGroupId,
              salesChannelId: channel.id,
            },
            applied: appliedPromotions.map((ap) => ({
              promotionId: ap.promotionId,
              couponId: ap.couponId ?? null,
              amount: ap.amount,
            })),
          }).catch(async (error: unknown) => {
            // Another order took the last use. The buyer reads what the order costs without the promotion.
            if (!(error instanceof HttpError) || error.code !== ERROR_CODES.PROMOTION_USAGE_LIMIT_REACHED) throw error;
            const details = error.details as Record<string, unknown> | undefined;
            const lostCoupon = couponCode !== null && details?.['couponCode'] === couponCode;
            const now = await this.computeMonetaryTotals({
              ...totalsInput,
              ...(lostCoupon ? { appliedPromotionCode: null } : {}),
            });
            if (lostCoupon) {
              couponCartId = cart.id;
              throw couponRemoved(
                cart.id,
                { code: couponCode, reason: 'usage_limit_reached' },
                { total: now.money.total, currency: now.currency },
              );
            }
            throw new HttpError(error.statusCode, error.code, error.message, {
              ...details,
              total: now.money.total,
              currency: now.currency,
            });
          });
        }

        // Feature 159 (contracts/orders-api.md §2; I-O1 … I-O3) — the layout of
        // the order's lines, decided once: an administrator's grouping, else the
        // grouping of the quote this order is vouched to be (from the lines the
        // judgement above already read — the port is not asked again), else the
        // basket's own order. The groups are written first and flushed: a line
        // references its group by a plain column and the unit of work orders
        // inserts by relations, which there are none of.
        const placedLines = items.map((item, index) => ({
          key: String(index),
          productId: item.productId,
          variantId: item.variantId ?? null,
          unitPrice: item.unitPrice,
          quantity: item.quantity,
        }));
        const lineLayout = options?.lineGrouping
          ? adminLayout(placedLines, options.lineGrouping)
          : quoteSource.sourceQuoteRequestId !== null
            ? carryQuoteGrouping(quoteSource.quoteRequestLines, placedLines)
            : basketLayout(placedLines);
        const orderGroupIdBySource = new Map<string, string>();
        if (lineLayout.groups.length > 0) {
          for (const group of lineLayout.groups) {
            const row = tx.create(OrderItemGroup, { orderId: order.id, name: group.name, position: group.position });
            orderGroupIdBySource.set(group.sourceId, row.id);
          }
          await tx.flush();
        }

        const orderItems = items.map((item, index) => {
          const product = productById.get(item.productId);
          const laidOut = lineLayout.lines.get(String(index));
          const groupId = laidOut?.groupSourceId ? (orderGroupIdBySource.get(laidOut.groupSourceId) ?? null) : null;
          // Feature 043 — when the line was ordered as a packaging unit, append
          // the unit name to the snapshot name so every order-derived document
          // shows it, and keep a structured snapshot for programmatic use.
          const baseName = product ? namesAtOrder.get(product.id) || product.name : '';
          const snapshotName = item.packagingUnitName
            ? `${baseName} (${item.packagingUnitName})`
            : baseName;
          // The line's stored gross: its net plus its share of its rate's VAT under
          // the one VAT method (issue #417), from the totals computed above, so the
          // order's line grosses add up to its products' gross.
          const lineMoney = money.lines[index]!;
          return tx.create(OrderItem, {
            orderId: order.id,
            productId: item.productId,
            productSnapshot: {
              sku: product?.sku ?? '',
              name: snapshotName,
              primaryAssetUrl: null,
            },
            productNames: product
              ? Object.fromEntries(
                  [...namesByLanguage].map(([language, names]) => [language, names.get(product.id) || product.name]),
                )
              : null,
            ...(item.packagingUnitName && item.packagingUnitBaseQuantity != null
              ? {
                  packagingUnitSnapshot: {
                    name: item.packagingUnitName,
                    names: Object.fromEntries(
                      [...unitNamesByLanguage].map(([language, names]) => [
                        language,
                        (item.packagingUnitId && names.get(item.packagingUnitId)) || item.packagingUnitName!,
                      ]),
                    ),
                    baseQuantity: item.packagingUnitBaseQuantity,
                  },
                }
              : {}),
            ...(item.variantId
              ? { variantId: item.variantId, variantSnapshot: variantById.get(item.variantId) ?? null }
              : {}),
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            // Feature 160 (FR-030) — the tier that priced the cart line, copied.
            priceSource: item.priceSource ?? null,
            // Feature 155 (FR-016a, D-44) — the product's returnable flag as it
            // stands now, from the one basket read above; copied once and never
            // updated. Always an explicit boolean (fail-closed): `null` is kept
            // for lines placed before the feature.
            returnableAtPurchase: returnableAtPurchase(product),
            // Feature 159 (I-O3) — the line's group and its place in its section.
            groupId,
            position: laidOut?.position ?? index,
            taxRate: lineMoney.taxRate,
            lineTotal: lineMoney.gross,
            // Issue #926 — what of the discount came off this line.
            discountAmount: lineMoney.discountAmount,
            discountNet: lineMoney.discountNet,
          });
        });
        await tx.persist(orderItems).flush();

        // US7 / T079 — persist one stock_allocations row per
        // (orderItem, warehouse) pair from the plan `inventory` returned, so
        // admins can trace fulfilment provenance and cancellation releases
        // reservations cleanly. Splits a single line across warehouses when the
        // plan emits multiple allocations (only the `default_first` strategy
        // does this today).
        //
        // After `persist(orderItems).flush()` and required to be:
        // `stock_allocations_order_item_fk` (`on delete restrict`) means this
        // row cannot exist before its order item does. See the import.
        // `allocationPlan` is empty when `inventory` is not effectively present,
        // so this loop reads `undefined` at every index and writes nothing.
        const allocationRows: Array<{
          orderItemId: string;
          warehouseId: string;
          quantity: number;
          isBackorder: boolean;
          productId: string;
          variantId: string | null;
        }> = [];
        for (let i = 0; i < orderItems.length; i++) {
          const plan = allocationPlan[i];
          if (!plan) continue;
          const oi = orderItems[i]!;
          for (const allocation of plan) {
            allocationRows.push({
              orderItemId: oi.id,
              warehouseId: allocation.warehouseId,
              quantity: allocation.quantity,
              isBackorder: allocation.isBackorder,
              productId: oi.productId,
              variantId: oi.variantId ?? null,
            });
          }
        }
        // The same `inventory` the reservation ran against, not a second call to
        // the accessor: presence is decided **once** per placement, at the top of
        // the block above, so a flip landing between the reservation and this
        // write cannot leave half a reservation behind. `allocationRows` is empty
        // whenever that answer was `null`, because the plan it is built from is.
        if (inventory !== null && allocationRows.length > 0) {
          await inventory.reservationApply.recordAllocationsForOrderItems(tx, {
            allocations: allocationRows,
          });
        }
        await tx.flush();

        // Close the cart, before the payment and everything after it that may have
        // an effect outside the database (issue #3526). `carts` locks it and
        // compares it with `basket`, which this order was allowed and priced on: a
        // changed cart is refused with 409 while nothing has been started, and a
        // second order from the same cart waits here and is refused in turn. A
        // line added meanwhile moves to the buyer's next cart.
        //
        // Written by `carts`, on **this** transaction, and held by
        // `carts_completed_order_fk` (`carts.completed_order_id` -> `orders.id`,
        // `on delete set null`): the pointer cannot be written before the order
        // exists, and a second transaction would commit the completion for a
        // placement that then failed — which is the property
        // `test/integration/orders/place-order-failure-preserves-cart.test.ts`
        // asserts. Not a `cartWritePort` call: that port opens its own
        // transaction, and this one may not.
        await this.neighbours.cartPlacementApply.closeForOrder(tx, {
          judged: basket,
          orderId: order.id,
          ...(approval?.automatic ? { automaticApproval: approval.automatic } : {}),
        });

        // Inside the placement transaction, and required to be: `payments_order_fk`
        // (`on delete restrict`) means this row cannot exist before the order does,
        // and the order does not commit until this method returns. See the import.
        //
        // Written by `payments`, on **this** transaction (feature 080, T048;
        // D-169, D-179). The constraint is untouched — a foreign key needs the
        // table and never the class — and what moved is the statement, to the
        // module that owns the table. Unconditional, above the credit-limit
        // branch, for every payment-method kind: the row is the order's record of
        // what is owed, which a bank transfer and a collection on delivery have
        // exactly as a card does.
        //
        // **No presence question here, unlike `invoices` and `inventory` below**
        // (D-179). There is no order without that record, so this module has no
        // degrade to offer and the gate on the owner's registration refuses the
        // placement — the `refuses-without` entry in this module's manifest. The
        // refusal is barely reachable and the entry's sentence says why: with
        // `payments` off there is no payment adapter, so `assertPaymentMethodUsable`
        // has already refused every method whose adapter that module contributes.
        // What it deliberately tolerates is a method whose adapter *no* module
        // registered, and that placement wrote this row into a switched-off
        // module's own table until the port was gated (issue #188's shape).
        const payment = await this.neighbours.paymentPlacementApply.openForOrder(tx, {
          orderId: order.id,
          paymentMethodId: paymentMethod.id,
          amount: money.total,
          currency,
          settled: nothingToPay,
        });

        // Feature 034 — invoke the adapter's storefront_order_created handler
        // (FR-021). Feature 036 — capture the returned StartPaymentResult and map
        // it to the response NextAction so the Success Page can route the buyer
        // (transfer details / gateway redirect / nothing). The bundled offline
        // adapters are side-effect-free here; credit_limit reserves inline below.
        // Gateway adapters fork a separate EM and often cannot see just-flushed
        // Order/Payment/Customer rows until this transaction commits — pass
        // everything the adapter needs to start payment (esp. TPay payer fields).
        const placer = await this.neighbours.customerAccountRead.findById(ctx.customerAccountId);
        const payerName =
          [placer?.firstName, placer?.lastName].filter(Boolean).join(' ').trim() ||
          billing.recipientName ||
          placer?.email ||
          null;
        const adapter = this.paymentAdapters?.get(paymentMethod.adapter);
        const startResult = adapter && !nothingToPay
          ? await adapter.onStorefrontOrderCreated({
              orderId: order.id,
              paymentId: payment.id,
              amount: total,
              currency,
              paymentMethodCode: paymentMethod.code,
              paymentMethodId: paymentMethod.id,
              salesChannelId: order.salesChannelId,
              payerEmail: placer?.email ?? null,
              payerName,
              billingCountry: billing.country ?? null,
              orderBusinessId: order.businessId ?? null,
            })
          : ({ kind: 'none' } as const);
        order.nextAction = this.mapNextAction(startResult, { total, currency });
        if (startResult.kind === 'redirect') {
          await this.neighbours.paymentPlacementApply.keepGatewayUrl(tx, { paymentId: payment.id, url: startResult.url });
        }

        // Feature 035 (FR-020) — fire the shipping adapter's order_created hook.
        // Offline adapters are no-ops; a Shipment is opened later by the explicit
        // shipment_created trigger, not here.
        const shippingAdapter = this.shippingAdapters?.get(deliveryMethod.adapter);
        if (shippingAdapter) {
          await shippingAdapter.onOrderCreated({
            orderId: order.id,
            deliveryMethodId: deliveryMethod.id,
            salesChannelId: order.salesChannelId,
            organizationId: ctx.organizationId,
            shippingAdapterData: order.shippingAdapterData ?? null,
            deliveryPhone:
              order.deliveryAddress.phone ?? order.billingAddress.phone ?? null,
            customerEmail: placer?.email ?? null,
          });
        }

        // Reserve credit limit when this order pays via the credit_limit driver.
        // Reservation runs INSIDE the order-placement transaction so a failure
        // (LIMIT_INSUFFICIENT, CURRENCY_MISMATCH, …) rolls back the Order row
        // and no dangling state remains (SC-011).
        if (paymentMethod.kind === 'credit_limit' && nothingToPay) {
          // Issue #3575 — nothing is drawn, so an exhausted limit refuses nothing; who may
          // choose the method stays as it is.
          await this.assertCreditGranted(payer?.usable.payerOrganizationId ?? null, ctx.organizationId, currency);
        } else if (paymentMethod.kind === 'credit_limit') {
          if (!this.creditLimit) {
            throw new HttpError(
              500,
              ERROR_CODES.INTERNAL,
              'Credit-limit driver is not wired into the order service.',
            );
          }
          // `specs/182-related-payers/` FR-065 — with a payer, the payer's credit (under
          // the inheritance rule), read under a system scope with the payer id from the
          // validated link: under the buyer's context the payer's grant reads as absent.
          const creditLimit = this.creditLimit;
          const reserveFor = (organizationId: string) =>
            creditLimit.reserve({ organizationId, orderId: order.id, amount: total, currency, tx });
          const result = payer
            ? await withSystemScope('orders: credit of the related payer', () =>
                reserveFor(payer.usable.payerOrganizationId),
              )
            : await reserveFor(ctx.organizationId);
          if (!result.ok) {
            if (result.code === 'LIMIT_INSUFFICIENT') {
              throw new HttpError(
                409,
                ERROR_CODES.LIMIT_INSUFFICIENT,
                `Available credit limit (${result.availableAmount}) is below order total (${total}).`,
                // Issue #86 — the figures the sentence above carried and the
                // bundle sentence that replaces it did not. Two-decimal strings
                // rather than numbers: the envelope substitutes a placeholder
                // with `String(value)` and formats nothing, so `999.5` would be
                // what the buyer read. The currency travels beside them so the
                // sentence is never a bare number. Both amounts are the placing
                // organization's own — what `GET /me/credit-limit` already tells
                // the same buyer, and the total of the order they are placing.
                {
                  availableAmount: roundHalfUp(result.availableAmount),
                  orderTotal: money.total,
                  currency,
                },
              );
            }
            if (result.code === 'CREDIT_LIMIT_NOT_GRANTED') throw creditNotGranted();
            if (result.code === 'CURRENCY_MISMATCH') throw creditCurrencyMismatch();
          }
          // Credit-limit-paid orders: the payment status is `deferred` until the
          // invoice is paid out-of-band; admin marks it paid via
          // POST /admin/orders/:id/payment-status which releases the reservation.
          //
          // The order's own column is this module's, and stays an assignment. The
          // payment row's is `payments`', and is now that module's own named
          // operation on this same transaction (feature 080, T048): the port hands
          // back a record rather than the managed entity, so there is nothing here
          // to assign to — which is the point of D-77's narrowing, and the reason
          // `deferred` is no longer a string this module spells about somebody
          // else's aggregate.
          order.paymentStatus = 'deferred';
          await this.neighbours.paymentPlacementApply.markDeferred(tx, { paymentId: payment.id });
        }

        await tx.flush();

        const occurredAt = new Date().toISOString();
        announce.push(() =>
          this.events.emit('order.created.v1', {
            eventId: randomUUID(),
            occurredAt,
            orderId: order.id,
            organizationId: ctx.organizationId,
            ...(options?.origin ? { origin: options.origin } : {}),
          }),
        );
        // Announced as a payment would have announced it: invoicing, webhooks and push follow it.
        announce.push(() =>
          emitOrderStatusAfter(this.events, {
            orderId: order.id,
            organizationId: order.organizationId,
            salesChannelId: order.salesChannelId,
            // A pending status gone by the time the order was written was never the order's.
            from: placedStatus === ORDER_STATUS_INITIAL ? ORDER_STATUS_INITIAL : pendingStatus,
            to: placedStatus,
            actor: { kind: 'system', source: 'payment' },
            businessId: order.businessId,
          }),
        );

        // Feature 045 (T092) — one fire-and-forget event per finalized redemption
        // for downstream consumers (analytics / webhooks). Not the enforcement
        // path — usage was already finalized atomically above.
        for (const ap of appliedPromotions) {
          announce.push(() =>
            this.events.emit('promotion.used.v1', {
              eventId: randomUUID(),
              occurredAt,
              orderId: order.id,
              promotionId: ap.promotionId,
              couponId: ap.couponId ?? null,
              amount: ap.amount,
            }),
          );
        }

        // The entry the bus records with the order (R-12, T183; issue #1887).
        // Names and structure only (`specs/conventions/audit-state.md`).
        // `storefront` and `integration` record the same entry, `order.place`.
        const layoutState = {
          order,
          layout: lineLayout,
          carriedCustomFieldKeys: carry?.carried ?? [],
        };
        const after =
          origin === 'api_key'
            ? apiKeyPlacementAuditState({ apiKeyId: options!.apiKeyId! }, order)
            : origin === 'on_behalf'
              ? placeOnBehalfAuditState({
                  ...layoutState,
                  // Feature 175 (FR-021) — the keys the administrator set on the create.
                  adminCustomFieldValues: options?.customFieldValues,
                })
              : placeAuditState(layoutState);

        return {
          placed: {
            order,
            organizationId: order.organizationId,
            salesChannelId: channel.id,
            currency,
            appliedPromotions: appliedPromotions.map((ap) => ({
              promotionId: ap.promotionId,
              couponId: ap.couponId ?? null,
            })),
          },
          after,
        };
      },
    }), options?.caller ?? {});
    // Every way to place an order comes through here, so this is where it takes its
    // turn: a transaction opened without one could wait for a connection others hold.
    const placed = this.neighbours.cartPlacementApply.inTurn(() => commandBus.run(placeCommand));
    const { order } = await placed.catch(async (error: unknown) => {
      if (workingBasketId) await this.discardRefusedWorkingBasket(ctx, workingBasketId);
      if (repriceCartId !== null) {
        // The refusal travels whatever happens here: a basket left stale is
        // refused again, and brought up to date again, on the next attempt.
        try {
          await this.neighbours.cartPlacementApply.refreshLinePrices({
            cartId: repriceCartId,
            organizationId: ctx.organizationId,
          });
        } catch (refreshError) {
          this.log?.warn(
            { err: refreshError, cartId: repriceCartId },
            '[orders] could not bring the cart prices up to date after refusing the placement',
          );
        }
      }
      if (couponCartId !== null) {
        // The refusal travels whatever happens here: the buyer's next cart read does the same.
        const cartId: string = couponCartId;
        const left = await this.neighbours.cartPlacementApply.dropUnusableCoupon({ cartId }).catch((dropError: unknown) => {
          this.log?.warn({ err: dropError, cartId }, '[orders] could not take the unusable coupon off the refused cart');
          return null;
        });
        if (left && left.approvalStatus !== 'not_required') {
          throw cartApprovalRequired({ id: cartId, approvalStatus: left.approvalStatus }, true);
        }
      }
      throw error;
    });

    // Post-commit: the order exists, so it can be announced.
    for (const emit of announce) emit();

    // Post-commit: order-confirmation e-mail (feature 034). Best effort — a
    // mail failure must not undo a placed order.
    try {
      await this.sendOrderConfirmation(order);
    } catch (error) {
      // Swallowed: the order is already committed; mail delivery is retried by
      // the transport, not by re-placing the order. Re-throwing here would
      // answer 503 to a placement that succeeded, which is why even the
      // presence answer the send lets travel stops at this seam — so it is
      // written down instead of vanishing (issue #78).
      orderEmailNotSent(undefined, { orderId: order.id, code: 'order_confirmation' }, 'failed', error);
    }
    return order;
  }

  async getById(orderId: string, ctx: CustomerContext): Promise<Order> {
    // A malformed id names no order; PostgreSQL would answer it with a 500 (issue #753).
    if (!isUuidShape(orderId)) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    const em = this.emFactory();
    const where = await this.#scopedOrderWhere(em, ctx, { id: orderId });
    const order = await em.findOne(Order, where);
    if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    return order;
  }

  async listForCustomer(ctx: CustomerContext): Promise<Order[]> {
    const em = this.emFactory();
    const where = await this.#scopedOrderWhere(em, ctx);
    return em.find(Order, where, { orderBy: { placedAt: 'desc' } });
  }

  /**
   * Delegates to OrderAccessService (T145). The rule itself — a holder of
   * `orders.view_organization` sees all org orders, anyone else only their
   * own — lives there so any module that needs to enforce it imports the
   * service rather than duplicating the SQL. Out-of-scope reads return no
   * rows and the caller raises 404, never 403, to avoid leaking existence.
   */
  async #scopedOrderWhere(
    em: EntityManager,
    ctx: CustomerContext,
    extra: Record<string, unknown> = {},
  ): Promise<Record<string, unknown>> {
    if (!this.accessService) {
      throw new Error('OrderService: a scoped order read needs the OrderAccessService it was built without.');
    }
    return this.accessService.scopedWhereWithEm(em, ctx, extra);
  }

  async listAll(): Promise<Order[]> {
    const em = this.emFactory();
    return em.find(Order, {}, { orderBy: { placedAt: 'desc' } });
  }

  /**
   * US7 / T080 — release every stock_allocations row tied to the order
   * (decrementing each affected stock_levels.reserved counter) and
   * stamp `released_at`. Idempotent — re-running this on a cancelled
   * order is a no-op because already-released rows are filtered out
   * by the `released_at IS NULL` predicate.
   *
   * **Both tables are written by their owner** since feature 080's T048: this
   * method read `order_items`, which it owns, and then reached `inventory`'s
   * `StockAllocation` and `StockLevel` classes through an `await import()`
   * inside the transaction body. That pair was the last dynamic reach in this
   * module and it had outlived the comment claiming D-94.4 had removed it.
   *
   * **Presence is decided first, and outside the transaction.** `inventory` is
   * switchable and this module is not, so the edge is `degrades-without` and a
   * gated port call inside a cancellation would be a 503 in the middle of one.
   * With the module off nothing is released — the allocation rows and the
   * counters stay exactly as they were, which is what makes switching a module
   * off non-destructive, and a release run once an operator switches it back on
   * releases them. Writing them anyway is the shape issue #188 names.
   */
  async releaseAllocations(orderId: string): Promise<{ released: number }> {
    // No coverage marker here since T048: this method writes nothing any more.
    // It reads its own `order_items` and hands them to the port, and the two
    // `inventory` tables are written on the other side of the seam, where the
    // marker and its reason now live. The audit trail is unchanged and belongs
    // to the audited `order.status_transition` (cancel) Command this is a
    // lifecycle side effect of.
    const inventory = this.neighbours.inventory();
    if (inventory === null) return { released: 0 };
    // One statement of the release, shared with the cancellation's
    // `stock.release` follow-up so the two cannot drift.
    return releaseOrderAllocations(this.emFactory, inventory.reservationApply, orderId);
  }

  /**
   * Admin payment-status transition (T210 + T149;
   * `specs/142-order-transition-atomicity/`, D8).
   *
   * The money-axis twin of `OrderTransitionService.apply`, and it had the same
   * defect one method away: it flushed `paymentStatus = paid` and then asked
   * `credit_limits` to release the reservation, so a refusal or a failure
   * there answered an error for a change that had already committed.
   *
   * The payment status, its audit entry and the credit release it owes now
   * commit in one transaction, with the order row locked. The release is
   * attempted at once and, if it cannot complete — `credit_limits` is switched
   * off, or the release fails — it stays recorded and is retried. The caller
   * is told the change was applied, because it was.
   *
   * D-179.3 still holds: `orders` asks `credit_limits` about nothing but the
   * credit an order actually drew. The rule reads `paymentMethodSnapshot.kind`,
   * stamped at placement from the same value that decides whether `reserve`
   * runs, so an order that is not on credit owes no follow-up at all.
   *
   * Issue #1574 — the move is one of `PAYMENT_STATUS_TRANSITIONS`' operator
   * edges or it is refused with 409 `ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED`
   * and writes nothing. 404 is answered first, so a refusal never confirms
   * that an order outside the caller's scope exists.
   */
  async transitionPaymentStatus(
    orderId: string,
    to: 'paid' | 'refunded',
    caller: CallerOptions = {},
  ): Promise<Order> {
    const em = this.emFactory();
    // Through the tenant filter first: a caller outside the order's scope gets
    // the same 404 a missing order does, before any lock is taken.
    if (!isUuidShape(orderId)) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    const visible = await em.findOne(Order, { id: orderId });
    if (!visible) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');

    // `specs/186-aggregate-ports/` US4 (T058) — one Command,
    // `order.payment_status_transition`: decided on the locked row, the new
    // status, its entry (the ambient actor, by the bus) and the credit release
    // it owes committed together; an order already there records nothing, and
    // a move that is not an operator edge is refused with nothing written.
    if (!this.commandBus) {
      throw new Error('OrderService: a payment-status change runs on the Command Bus, and none was supplied.');
    }
    const { order, owes, from } = await this.commandBus.run(
      withCallerOptions(
        makeOrderPaymentStatusTransitionCommand({ effects: this.transitionEffects }, { orderId, to }),
        caller,
      ),
    );

    announcePaymentStatusChange(this.events, order, from);

    if (owes && this.transitionEffects) {
      try {
        await this.transitionEffects.drainForOrder(order.id);
      } catch (error) {
        // The same narrow tolerance as the lifecycle transition's: the change
        // is committed and its follow-up recorded, so a drain that could not
        // run is the sweep's to retry and not the caller's to be told about. A
        // module switched off in the instant between the handler's presence
        // answer and its port call is not swallowed.
        rethrowIfModuleDisabled(error);
        this.log?.warn(
          { orderId: order.id, error: error instanceof Error ? error.message : String(error) },
          'orders: the immediate attempt at a payment-status follow-up failed; the sweep retries it',
        );
      }
    }
    return order;
  }

  /**
   * The name a minimum refusal gives a product: its effective name at the basket's (channel,
   * language) (feature 174, FR-030), else its Global name; the id when the record is gone.
   */
  #productName(
    productById: ReadonlyMap<string, { name: string }>,
    productId: string,
    namesAtScope: ReadonlyMap<string, string>,
  ): string {
    const product = productById.get(productId);
    return namesAtScope.get(productId) || (product ? product.name : '') || productId;
  }

  /**
   * Feature 174 (FR-030) — product id → its effective name at (`channelId`, `languageCode`), as
   * `catalog` answers it. No channel: no entry (the caller keeps the Global name, FR-031).
   */
  async #namesAt(
    productIds: readonly string[],
    channelId: string | null,
    languageCode: string | null,
  ): Promise<Map<string, string>> {
    if (productIds.length === 0 || channelId === null) return new Map();
    const texts = await this.neighbours.catalogProductAvailability.effectiveTexts([...new Set(productIds)], {
      channelId,
      languageCode,
    });
    return new Map([...texts].map(([id, text]) => [id, text.name]));
  }
}

/**
 * `specs/199-quote-request-parties/` checkpoint A — a basket is made from a quote when it is marked
 * so, or when any line carries the quote its agreement came from.
 */
export function isQuoteSourcedBasket(
  cart: { readonly sourceQuoteRequestId: string | null },
  items: ReadonlyArray<{ readonly quoteRequestId?: string | null }>,
): boolean {
  return cart.sourceQuoteRequestId != null || items.some((item) => item.quoteRequestId != null);
}

type CurrencyLines = ReadonlyArray<{ readonly currency: string }>;

/** Refuse a paid method whose surcharge is not denominated in this channel's order currency. */
export function assertPaymentSurchargeCurrency(
  method: { readonly additionalPrice: string | number; readonly currency?: string | null },
  orderCurrency: string,
  items: CurrencyLines,
): void {
  if (Number(method.additionalPrice) === 0) return;
  if (method.currency === orderCurrency) return;
  throw new HttpError(
    409,
    ERROR_CODES.ORDER_CURRENCY_MISMATCH,
    'The payment surcharge must use the sales channel currency. Choose a compatible payment method.',
    { code: 'payment_surcharge_currency_mismatch', orderCurrency,
      lineCurrencies: [...new Set(items.map((item) => item.currency))].sort(),
      paymentCurrency: method.currency ?? null, methodType: 'payment' },
  );
}

function orderCurrencyMismatch(orderCurrency: string, items: CurrencyLines, deliveryMethodCurrency?: string): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.ORDER_CURRENCY_MISMATCH,
    'Basket prices and the selected delivery method must use the sales channel currency.',
    {
      orderCurrency,
      lineCurrencies: [...new Set(items.map((item) => item.currency))].sort(),
      ...(deliveryMethodCurrency !== undefined ? { deliveryMethodCurrency } : {}),
    },
  );
}

export function assertDeliveryCurrency(orderCurrency: string, deliveryMethodCurrency: string, items: CurrencyLines): void {
  if (deliveryMethodCurrency !== orderCurrency) throw orderCurrencyMismatch(orderCurrency, items, deliveryMethodCurrency);
}

export function assertLineCurrencies(orderCurrency: string, items: CurrencyLines): void {
  if (items.some((item) => item.currency !== orderCurrency)) throw orderCurrencyMismatch(orderCurrency, items);
}

function cartPriceChanged(priceDrift: readonly CartLinePriceDrift[]): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.CART_PRICE_CHANGED,
    'The prices in the cart have changed; review the cart and place the order again.',
    {
      lines: priceDrift.map((line) => ({
        productId: line.productId,
        variantId: line.variantId,
        quantity: line.quantity,
        previousUnitPrice: line.storedUnitPrice,
        currentUnitPrice: line.currentUnitPrice,
        currency: line.currentCurrency ?? line.storedCurrency,
      })),
    },
  );
}

/**
 * Issue #86 — a delivery method that is not active, or not there, is refused
 * with the code the method gates use, not `VALIDATION_FAILED`: the envelope
 * never replaces that code's message, so the buyer read it in English.
 */
function deliveryMethodNotActive(deliveryMethodId: string): HttpError {
  return new HttpError(
    400,
    ERROR_CODES.ORDER_DELIVERY_METHOD_UNAVAILABLE,
    'Delivery method is not active.',
    { deliveryMethodId },
  );
}

/** The payment twin of {@link deliveryMethodNotActive}. */
function paymentMethodNotActive(paymentMethodId: string): HttpError {
  return new HttpError(
    400,
    ERROR_CODES.ORDER_PAYMENT_METHOD_UNAVAILABLE,
    'Payment method is not active.',
    { paymentMethodId },
  );
}

/** Issue #3309 — an order placed from a quote names another payer than the quote, or that payer cannot pay now. */
function quotePayerNotUsable(token: QuotePayerRefusal | 'mismatch'): HttpError {
  return new HttpError(422, ERROR_CODES.QUOTE_PAYER_NOT_USABLE, 'The payer named on the quote cannot pay for this order.', {
    code: token,
  });
}

/**
 * `specs/182-related-payers/` FR-117, FR-060 — a cart on a payer's commercial terms is priced
 * for that payer, so it can be placed only naming that payer: the checkout shows it fixed, and a
 * request naming another payer, or none, is refused before anything is written.
 */
function assertCartContextNamed(
  cart: Pick<CartRecord, 'buyingForOrganizationId' | 'buyingForTerms'> | null,
  payerOrganizationId: string | undefined | null,
): void {
  if (cart?.buyingForTerms !== 'payer' || !cart.buyingForOrganizationId) return;
  if (payerOrganizationId === cart.buyingForOrganizationId) return;
  throw new HttpError(422, ERROR_CODES.RELATED_PAYER_NOT_USABLE, 'This payer cannot be used for this order right now.', {
    reason: 'cart_bought_for_payer',
  });
}
