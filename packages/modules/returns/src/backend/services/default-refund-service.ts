import type { EntityManager } from '@mikro-orm/postgresql';
import { compareDecimals, moneyDifference, moneySum, type OrderReturnContext } from '@endora-commerce/contracts';
import { ReturnCase } from '../entities/return-case.entity.js';
import { ReturnCaseItem } from '../entities/return-case-item.entity.js';
import {
  entersKeptState,
  entersKeptStateProvisionally,
  refundsOutsideKeptState,
  VOID_STATUS_CODES,
} from '../domain/kept-state.js';
import { caseReference } from '../domain/case-reference.js';
import {
  approvedAmount,
  effectiveDefaultRefunds,
  lineValue,
  withdrawalRefunds,
  type RefundOrder,
  type WithdrawalLineRefund,
} from '../domain/refund-math.js';
import { lineUnits, reductionOn, type LineUnits } from '../domain/withdrawable-units.js';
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
 * What became of the units of each order line, as a consumer's withdrawal counts them (issue #905):
 * a unit whose complaint was refused, or ended with a replacement or a repair, is the customer's
 * again. `excludeCaseId` is the case being settled.
 */
export function withdrawalUnits(context: OrderReturnContext, history: OrderCases, excludeCaseId?: string): Map<string, LineUnits> {
  const order = refundOrderOf(context);
  const filed = new Map(history.cases.filter((c) => c.id !== excludeCaseId).map((c) => [c.id, c]));
  const cases = history.items
    .flatMap((it) => {
      const rc = filed.get(it.returnCaseId);
      return rc ? [{ rc, it }] : [];
    })
    .sort((a, b) => a.rc.submittedAt.getTime() - b.rc.submittedAt.getTime())
    .map(({ rc, it }) => ({
      kind: rc.kind,
      resolutionType: rc.resolutionType ?? null,
      statusCode: rc.statusCode,
      orderItemId: it.orderItemId,
      quantity: it.quantity,
      amount: approvedAmount(it.approvedRefundAmount),
    }));
  return new Map(
    context.lines.map((l) => [l.orderItemId, lineUnits({ ...l, paid: cases.length === 0 ? '0.00' : lineValue(order, l.orderItemId) }, cases)]),
  );
}

/** The quantities of each line a withdrawal may not name, as `returnableLines` reads them. */
export function takenFromWithdrawal(context: OrderReturnContext, units: ReadonlyMap<string, LineUnits>): Map<string, number> {
  return new Map(context.lines.map((l) => [l.orderItemId, l.purchasedQty - units.get(l.orderItemId)!.withdrawable]));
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
  /** A consumer's withdrawal: a price reduction is taken off the units it was paid for. */
  consumerWithdrawal?: boolean;
  current: ReadonlyArray<{ orderItemId: string; quantity: number }>;
}): WithdrawalLineRefund[] {
  const counts = input.basis === 'settled' ? entersKeptState : entersKeptStateProvisionally;
  const others = input.history.cases.filter((c) => c.id !== input.excludeCaseId);
  const kept = new Set(others.filter(counts).map((c) => c.id));
  const before = input.history.items.filter((it) => kept.has(it.returnCaseId));
  const earlier = before.map((it) => ({
    orderItemId: it.orderItemId,
    quantity: it.quantity,
    defaultRefundAmount: it.defaultRefundAmount,
    defaultDiscountAmount: it.defaultDiscountAmount,
  }));
  const complaints = complaintMoney(input.history, input.excludeCaseId);
  const order = refundOrderOf(input.context);
  if (input.consumerWithdrawal === true && complaints.some((c) => compareDecimals(c.amount, 0) > 0)) {
    return withdrawalRefunds({ ...order, earlier, complaints, current: input.current, ...reductionsOn(input, before) });
  }
  return effectiveDefaultRefunds({ ...order, earlier, complaints, kind: input.kind, current: input.current }).map((d) => ({
    ...d,
    proposed: d.effective,
  }));
}

/** How the price reductions of each line fall on the units withdrawn now, after `before` came back. */
function reductionsOn(
  input: { context: OrderReturnContext; history: OrderCases; excludeCaseId?: string },
  before: readonly OrderCaseItem[],
): Pick<Parameters<typeof withdrawalRefunds>[0], 'takenOff' | 'reductionOf'> {
  const units = withdrawalUnits(input.context, input.history, input.excludeCaseId);
  const withdrawals = new Set(input.history.cases.filter((c) => c.consumerWithdrawal === true).map((c) => c.id));
  // Sent back and replaced or repaired: gone from the line, without being refunded.
  const exchanged = new Set(
    input.history.cases
      .filter((c) => c.id !== input.excludeCaseId && c.kind === 'return' && !VOID_STATUS_CODES.has(c.statusCode))
      .filter((c) => c.resolutionType === 'replacement' || c.resolutionType === 'repair')
      .map((c) => c.id),
  );
  const quantityOn = (items: readonly OrderCaseItem[], orderItemId: string) =>
    items.filter((it) => it.orderItemId === orderItemId).reduce((sum, it) => sum + it.quantity, 0);
  const reductionOf = (orderItemId: string, from: number, quantity: number): string => {
    const line = units.get(orderItemId);
    const purchasedQty = input.context.lines.find((l) => l.orderItemId === orderItemId)?.purchasedQty;
    if (!line || purchasedQty === undefined) return '0.00';
    const away = quantityOn(input.history.items.filter((it) => exchanged.has(it.returnCaseId)), orderItemId);
    return reductionOn({ ...line, purchasedQty, unavailable: line.underComplaint + line.refundedInFull + away }, from, quantity);
  };
  return {
    reductionOf: (orderItemId, own, quantity) => reductionOf(orderItemId, quantityOn(before, orderItemId) + own, quantity),
    // What an operator approved in full in spite of a reduction was not taken off.
    takenOff: (orderItemId) => {
      const own = before.filter((it) => it.orderItemId === orderItemId && withdrawals.has(it.returnCaseId));
      const withheld = moneySum(['0', ...own.map((it) => moneyDifference(it.defaultRefundAmount, approvedAmount(it.approvedRefundAmount)))]);
      const due = reductionOf(orderItemId, 0, quantityOn(before, orderItemId));
      const least = compareDecimals(withheld, due) < 0 ? withheld : due;
      return compareDecimals(least, 0) < 0 ? '0.00' : least;
    },
  };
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
  /** A consumer's withdrawal: units whose whole price a complaint gave back are back as well. */
  consumerWithdrawal?: boolean;
}): { delivery: ChargeRefund; surcharge: ChargeRefund } {
  const counts = input.basis === 'settled' ? entersKeptState : entersKeptStateProvisionally;
  const kept = input.history.cases.filter((c) => c.id !== input.excludeCaseId).filter(counts);
  const keptIds = new Set(kept.map((c) => c.id));
  return chargeRefunds({
    isPersonal: input.isPersonal,
    kind: input.kind,
    completes: completesOrder(
      input.context.lines,
      [
        ...input.history.items.filter((it) => keptIds.has(it.returnCaseId)),
        ...(input.consumerWithdrawal === true
          ? [...withdrawalUnits(input.context, input.history, input.excludeCaseId)].map(([orderItemId, u]) => ({ orderItemId, quantity: u.refundedInFull }))
          : []),
      ],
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

