import type { EntityManager } from '@mikro-orm/postgresql';
import { moneySum, type OrderReturnContext } from '@endora-commerce/contracts';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import {
  entersKeptState,
  entersKeptStateProvisionally,
  refundsOutsideKeptState,
  VOID_STATUS_CODES,
} from '../domain/kept-state.js';
import { caseReference } from '../domain/case-reference.js';
import { approvedAmount, effectiveDefaultRefunds, type RefundOrder } from '../domain/refund-math.js';
import { chargeRefunds, completesOrder, type ChargeRefund } from '../domain/charge-refunds.js';
import { isLineReturnable } from './return-eligibility.js';

/**
 * The default refund of a case's lines, from the order and its other cases
 * (issues #874 and #875) — one reading for case creation, the settlement and
 * the settlement prefill, so the three never disagree on which cases count.
 *
 * - **`settled`**, at settlement under the order's lock and in the prefill: the
 *   cases already settled. The kept state is the `return` cases settled with a
 *   refund or a credit; a case rejected, replaced or repaired takes nothing
 *   off it, so it leaves no cent behind.
 * - **`provisional`**, at creation: the live returns not settled yet count as
 *   well, so a second case opened before the first is settled is shown what it
 *   will refund when the cases are settled in the order they were opened. The
 *   settlement recomputes it.
 *
 * On either basis a complaint settled with money is outside the kept state: it
 * counts against what is left paid and against the line it names (the line
 * ceiling, {@link effectiveDefaultRefunds}).
 */

/**
 * A line of a case against an order: it names its order line. Every line an order's
 * cases hold is one; a line of a case without a platform order
 * (`specs/180-off-platform-complaints/`) never reaches the order's history.
 */
export type OrderCaseItem = ReturnCaseItem & { orderItemId: string };

export function isOrderCaseItem(item: ReturnCaseItem): item is OrderCaseItem {
  return item.orderItemId != null;
}

/** An order's cases and their lines, as one read. */
export interface OrderCases {
  cases: readonly ReturnCase[];
  items: readonly OrderCaseItem[];
}

export type KeptStateBasis = 'settled' | 'provisional';

/** Every case of the order, with its lines, in the caller's tenant scope. */
export async function loadOrderCases(em: EntityManager, orderId: string): Promise<OrderCases> {
  const cases = await em.find(ReturnCase, { orderId });
  if (cases.length === 0) return { cases, items: [] };
  const items = await em.find(ReturnCaseItem, { returnCaseId: { $in: cases.map((c) => c.id) } }, { orderBy: { id: 'asc' } });
  return { cases, items: items.filter(isOrderCaseItem) };
}

/** The lines of the order's live (not rejected, not cancelled) cases: what takes up returnable quantity. */
export function liveItems(history: OrderCases): OrderCaseItem[] {
  const live = new Set(history.cases.filter((c) => !VOID_STATUS_CODES.has(c.statusCode)).map((c) => c.id));
  return history.items.filter((it) => live.has(it.returnCaseId));
}

/** The order facts the refund rule reads, from what the order stored. */
export function refundOrderOf(context: OrderReturnContext): RefundOrder {
  return {
    vatMethod: context.vatMethod,
    productsPaidTotal: context.productsPaidTotal,
    discountTotal: context.discountTotal,
    charges: (context.chargeLines ?? []).map(({ rate, net, gross }) => ({ rate, net, gross })),
    orderLines: context.lines.map((l) => ({
      orderItemId: l.orderItemId,
      unitNetPrice: l.unitNetPrice,
      taxRate: l.taxRate,
      purchasedQty: l.purchasedQty,
      paidLineAmount: approvedAmount(l.paidLineAmount),
      discountAmount: l.discountAmount ?? '0.00',
      returnable: isLineReturnable(l.returnableAtPurchase),
    })),
  };
}

/**
 * The complaint money of the order's cases, one entry per case line (issue
 * #874): the lines of the complaints settled with a refund or a credit
 * ({@link refundsOutsideKeptState}), whatever state the money is in, at their
 * approved amounts. The default refund counts it against the line it names;
 * an invoice issued afterwards shows it as a price reduction of that line
 * (issue #1364, `ReturnRefundReadService.listPriceReductions`), so the two
 * read one set. `excludeCaseId` is the case being settled.
 */
export function complaintMoney(history: OrderCases, excludeCaseId?: string): Array<{ orderItemId: string; amount: string }> {
  const outside = new Set(
    history.cases.filter((c) => c.id !== excludeCaseId).filter(refundsOutsideKeptState).map((c) => c.id),
  );
  return history.items
    .filter((it) => outside.has(it.returnCaseId))
    .map((it) => ({ orderItemId: it.orderItemId, amount: approvedAmount(it.approvedRefundAmount) }));
}

/**
 * The complaints that already gave money back for each order line (issue #921),
 * one entry per case, oldest first: the {@link complaintMoney} of the order, by
 * the case it was paid in. A line approved at zero names nothing.
 */
export function complaintsByLine(
  history: OrderCases,
  excludeCaseId: string,
): Map<string, Array<{ returnCaseId: string; reference: string; amount: number }>> {
  const byLine = new Map<string, Array<{ returnCaseId: string; reference: string; amount: number }>>();
  const complaints = history.cases
    .filter((c) => c.id !== excludeCaseId && refundsOutsideKeptState(c))
    .sort((a, b) => a.submittedAt.getTime() - b.submittedAt.getTime());
  for (const c of complaints) {
    const amounts = new Map<string, string[]>();
    for (const it of history.items.filter((item) => item.returnCaseId === c.id)) {
      amounts.set(it.orderItemId, [...(amounts.get(it.orderItemId) ?? []), approvedAmount(it.approvedRefundAmount)]);
    }
    for (const [orderItemId, approved] of amounts) {
      const amount = Number(moneySum(approved));
      if (amount <= 0) continue;
      byLine.set(orderItemId, [...(byLine.get(orderItemId) ?? []), { returnCaseId: c.id, reference: caseReference(c), amount }]);
    }
  }
  return byLine;
}

/**
 * The default refund, its discount, the effective default the line ceiling
 * leaves and the ceiling itself, for each of `current`, in its order.
 * `excludeCaseId` is the case being settled, which is never its own history.
 */
export function caseDefaults(input: {
  context: OrderReturnContext;
  history: OrderCases;
  basis: KeptStateBasis;
  excludeCaseId?: string;
  kind: 'return' | 'complaint';
  current: ReadonlyArray<{ orderItemId: string; quantity: number }>;
}): ReturnType<typeof effectiveDefaultRefunds> {
  const counts = input.basis === 'settled' ? entersKeptState : entersKeptStateProvisionally;
  const others = input.history.cases.filter((c) => c.id !== input.excludeCaseId);
  const kept = new Set(others.filter(counts).map((c) => c.id));
  return effectiveDefaultRefunds({
    ...refundOrderOf(input.context),
    earlier: input.history.items
      .filter((it) => kept.has(it.returnCaseId))
      .map((it) => ({
        orderItemId: it.orderItemId,
        quantity: it.quantity,
        defaultRefundAmount: it.defaultRefundAmount,
        defaultDiscountAmount: it.defaultDiscountAmount,
      })),
    complaints: complaintMoney(input.history, input.excludeCaseId),
    kind: input.kind,
    current: input.current,
  });
}

/**
 * The order's charges a case refunds (issue #876): the cap and the default of
 * the delivery cost and of the payment surcharge, on the same basis — and over
 * the same cases — as {@link caseDefaults}, so the case that completes the
 * withdrawal is the one the goods' rule completes on. `isPersonal` and
 * `withinWindow` are the caller's to establish (`domain/charge-refunds.ts`).
 */
export function caseCharges(input: {
  context: OrderReturnContext;
  history: OrderCases;
  basis: KeptStateBasis;
  excludeCaseId?: string;
  kind: 'return' | 'complaint';
  current: ReadonlyArray<{ orderItemId: string; quantity: number }>;
  isPersonal: boolean;
  withinWindow: boolean;
}): { delivery: ChargeRefund; surcharge: ChargeRefund } {
  const counts = input.basis === 'settled' ? entersKeptState : entersKeptStateProvisionally;
  const kept = input.history.cases.filter((c) => c.id !== input.excludeCaseId).filter(counts);
  const keptIds = new Set(kept.map((c) => c.id));
  return chargeRefunds({
    isPersonal: input.isPersonal,
    kind: input.kind,
    completes: completesOrder(
      input.context.lines,
      input.history.items.filter((it) => keptIds.has(it.returnCaseId)),
      input.current,
    ),
    withinWindow: input.withinWindow,
    paid: { delivery: input.context.deliveryTotal, surcharge: input.context.paymentSurcharge },
    refundedBefore: {
      delivery: moneySum(kept.map((c) => c.approvedDeliveryRefund)),
      surcharge: moneySum(kept.map((c) => c.approvedSurchargeRefund)),
    },
  });
}

