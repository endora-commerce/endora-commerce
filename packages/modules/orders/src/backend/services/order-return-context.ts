import { mayHoldCreditLimitReservation } from '../domain/credit-limit-reservation.js';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ORDER_STATUS_COMPLETED } from '../domain/order-status-graph.js';
import { Order } from '../entities/order.entity.js';
import type { OrderChargeLine, OrderReturnContext, OrderReturnContextPort, OrderVatMethod, PaymentReadPort } from '@endora-commerce/contracts';
import { movedOnlyByPayment } from '../domain/status-authorship.js';
import { ORDER_STATUS_TRANSITION_ACTION } from '../commands/order-status-transition.command.js';
import type { OrderStatusGraphService } from './order-status-graph-service.js';
import { statusTransitionRecordOf, type OrderTransitionHistoryReader } from './order-transition-history.js';
import { loadArrangedOrderLines } from './order-line-order.js';
import { orderDiscountNet, type DiscountedLine } from './order-money.js';
import { decimalDifference, decimalSum, lineNameWithVariant, quotientHalfUp, roundHalfUp, isUuidShape, unmatchedPaymentsOf } from '@endora-commerce/contracts';

/**
 * Orders-side implementation of `OrderReturnContextPort` (feature 046, R4).
 * Exposes the order facts the returns module needs through a single documented
 * interface, so the returns module never reads `orders` tables directly.
 *
 * The interface itself is published in `@endora-commerce/contracts` (feature 075, Phase P);
 * `returns` declares the shape it needs and this module implements it, which is
 * the direction the port was designed in and the reason it can be named from
 * both sides without either module importing the other.
 *
 * The fulfilment-completing anchor is the moment the order entered its
 * completing status (`completed`), stored once as `orders.completed_at` (issue
 * #905). It used to be the order's `updatedAt`, which any later edit moved
 * forward; the interface did not change. A completed row without the stamp —
 * not expected, since the migration backfilled every one and the entity stamps
 * every new one — reports `null`, never a moment that drifts. Nothing here reads
 * `shipments`, so that module's off-state changes nothing about the anchor.
 */

/** Issue #3757 — `deferred` is a credit-limit order, which `owedOnCreditLimit` speaks for. */
export function paymentIsRecorded(paymentStatus: Order['paymentStatus']): boolean {
  return paymentStatus !== 'awaiting_payment' && paymentStatus !== 'failed';
}

/** Issue #3377 — placement reserved the credit, and only `paid` (or a cancellation) releases it. */
function isOwedOnCreditLimit(order: Parameters<typeof mayHoldCreditLimitReservation>[0] & Pick<Order, 'paymentStatus'>): boolean {
  return mayHoldCreditLimitReservation(order) && order.paymentStatus !== 'paid';
}

export class OrderReturnContextProvider implements OrderReturnContextPort {
  constructor(
    private readonly emFactory: () => EntityManager,
    /** What says whether the shop has worked on the order (issue #905). */
    private readonly lifecycle: {
      readonly graph: () => Pick<OrderStatusGraphService, 'loadGraph'>;
      readonly history: OrderTransitionHistoryReader;
    },
    /** `null` while `payments` is off. */
    private readonly payments: () => Pick<PaymentReadPort, 'listByOrderId'> | null = () => null,
  ) {}

  async getReturnContext(orderId: string): Promise<OrderReturnContext | null> {
    const em = this.emFactory();
    if (!isUuidShape(orderId)) return null;
    const order = await em.findOne(Order, { id: orderId });
    if (!order) return null;
    // Feature 159 — the lines in the order's display order.
    const items = (await loadArrangedOrderLines(em, orderId)).lines;

    const context = { ...returnContextFrom(order, items), notStartedByShop: await this.#notStarted(order) };
    if (context.paymentRecorded !== false) return context;
    const unmatchedPayments = unmatchedPaymentsOf((await this.payments()?.listByOrderId(order.id)) ?? []);
    return unmatchedPayments.length > 0 ? { ...context, unmatchedPayments } : context;
  }

  async ordersWithoutPayment(orderIds: readonly string[]): Promise<ReadonlySet<string>> {
    const ids = [...new Set(orderIds)].filter(isUuidShape);
    if (ids.length === 0) return new Set();
    const orders = await this.emFactory().find(Order, { id: { $in: ids } }, { fields: ['paymentStatus', 'paymentMethodSnapshot'] });
    return new Set(orders.filter((o) => !paymentIsRecorded(o.paymentStatus) && !isOwedOnCreditLimit(o)).map((o) => o.id));
  }

  async #notStarted(order: Order): Promise<boolean> {
    if (order.status === ORDER_STATUS_COMPLETED) return false;
    const initialStatus = (await this.lifecycle.graph().loadGraph()).initialCode();
    const entries =
      order.status === initialStatus
        ? []
        : await this.lifecycle.history.findByObjectIds({
            action: ORDER_STATUS_TRANSITION_ACTION,
            objectType: 'order',
            objectIds: [order.id],
          });
    return movedOnlyByPayment(entries.map(statusTransitionRecordOf), { status: order.status, initialStatus });
  }
}

/**
 * The return context of an order from **what it stored**, never recomputed
 * (issue #417, review of PR #423): each line's stored gross, what the products
 * were charged from the stored totals, and the VAT method the order was placed
 * under — so a return of an order placed before 0.108.0, or before its charges
 * carried VAT (issue #904), refunds what that order actually charged.
 */
export function returnContextFrom(
  order: Pick<
    Order,
    | 'salesChannelId'
    | 'placedByCustomerAccountId'
    | 'organizationId'
    | 'currency'
    | 'status'
    | 'paymentStatus'
    | 'completedAt'
    | 'placedAt'
    | 'paymentMethodId'
    | 'subtotal'
    | 'taxTotal'
    | 'discountTotal'
  > & {
    vatMethod?: OrderVatMethod | null | undefined;
    /** Issue #905 — absent on an order placed before they were recorded. */
    placedByPersonalAccount?: boolean | null | undefined;
    placedWithTaxId?: boolean | null | undefined;
    billingAddress?: { taxId?: string } | null | undefined;
    /** Issue #904 — absent on a caller that predates it: read as charges without VAT. */
    chargeLines?: OrderChargeLine[] | null | undefined;
    /** `specs/182-related-payers/` — absent on a caller that predates it: read as no payer. */
    payerOrganizationId?: string | null | undefined;
    /** Issue #876 — absent on a caller that predates it: read as no delivery. */
    deliveryTotal?: string | undefined;
    paymentMethodSnapshot?: { kind?: string; additionalPrice?: number | string | undefined } | null | undefined;
  },
  items: ReadonlyArray<DiscountedLine & {
    id: string;
    productId: string;
    productSnapshot: { name: string };
    variantSnapshot?: { label: string } | null | undefined;
    quantity: number;
    unitPrice: string;
    taxRate: string;
    lineTotal: string;
    returnableAtPurchase?: boolean | null | undefined;
  }>,
): OrderReturnContext {
  const deliveryTotal = roundHalfUp(order.deliveryTotal ?? '0');
  const paymentSurcharge = roundHalfUp(order.paymentMethodSnapshot?.additionalPrice ?? 0);
  // Since issue #904 the tax total holds the charges' VAT too, and theirs alone
  // comes back out with their nets: goods net + all VAT + charge nets − charge
  // grosses. On an order placed before, a charge's net is its gross.
  const chargesNet = decimalSum('0', ...(order.chargeLines ?? []).map((c) => c.net));
  const chargesGross = order.chargeLines ? decimalSum(deliveryTotal, paymentSurcharge) : '0';
  const completing = order.status === ORDER_STATUS_COMPLETED;
  return {
    salesChannelId: order.salesChannelId,
    customerAccountId: order.placedByCustomerAccountId,
    organizationId: order.organizationId ?? null,
    // `specs/182-related-payers/` (RP-7, FR-082) — the refund target is the payer.
    payerOrganizationId: order.payerOrganizationId ?? null,
    currency: order.currency,
    completingStatusEnteredAt: completing ? (order.completedAt ?? null) : null,
    // `specs/177-tax-id-scope/` FR-040 — `returns` compares it with the
    // organization's `convertedToCompanyAt`.
    placedAt: order.placedAt,
    // Issue #905 — whether the buyer was a consumer is decided by what was known then.
    buyerAtPlacement:
      order.placedByPersonalAccount == null
        ? null
        : {
            personalAccount: order.placedByPersonalAccount,
            taxIdGiven: order.placedWithTaxId === true,
            taxId: order.billingAddress?.taxId ?? null,
          },
    // Issue #905 — the refund of a consumer's withdrawal proposes it.
    paymentMethodId: order.paymentMethodId ?? null,
    paymentMethodKind: order.paymentMethodSnapshot?.kind ?? null,
    owedOnCreditLimit: isOwedOnCreditLimit(order),
    paymentRecorded: paymentIsRecorded(order.paymentStatus),
    // Every method since 0.108.0 is VAT per rate on the sum of the nets.
    vatMethod: order.vatMethod ? 'per_rate' : null,
    chargeLines: order.chargeLines ?? null,
    // The products were charged their net less the discount's, plus the VAT.
    // Since issue #926 the tax total is after the discount; on an order placed
    // before, the discount carried none and its net is its gross. Delivery and
    // the surcharge are not products.
    productsPaidTotal: roundHalfUp(
      decimalDifference(
        decimalSum(order.subtotal, order.taxTotal, chargesNet),
        decimalSum(chargesGross, orderDiscountNet(order.discountTotal ?? '0', items)),
      ),
    ),
    discountTotal: roundHalfUp(order.discountTotal ?? '0'),
    // Issue #876 — what the order charged beside its products, as stored: a
    // consumer's withdrawal from the whole sale refunds both (Directive
    // 2011/83 art. 13(1)). The surcharge is the one captured at placement
    // (feature 034), which the invoice itemises the same way.
    deliveryTotal,
    paymentSurcharge,
    lines: items.map((it) => ({
      orderItemId: it.id,
      productId: it.productId,
      // Issue #3558 — a return says which variant comes back; the case keeps 512 characters.
      name: lineNameWithVariant(it.productSnapshot.name, it.variantSnapshot?.label, 512),
      purchasedQty: it.quantity,
      // Two-place decimals read as numbers losslessly; the unit amount is informational.
      paidUnitAmount: Number(quotientHalfUp(it.lineTotal, it.quantity || 1, 4)),
      paidLineAmount: Number(roundHalfUp(it.lineTotal)),
      unitNetPrice: it.unitPrice,
      taxRate: it.taxRate,
      // Issue #3406 — a return refunds the line less its own discount.
      discountAmount: roundHalfUp(it.discountAmount ?? '0'),
      // Feature 155 (FR-016a) — the stamp placement recorded, reported as
      // it is: `null` only on a line placed before the feature. What `null`
      // means for a return (FR-025) is `returns`' policy, not this port's.
      returnableAtPurchase: it.returnableAtPurchase ?? null,
    })),
  };
}
