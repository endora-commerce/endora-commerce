import { compareDecimals, moneyDifference, moneySum, roundHalfUp } from '@endora-commerce/contracts';
import { approvedAmount, lineValue, type RefundOrder } from './refund-math.js';
import { entersKeptState, refundsOutsideKeptState, type KeptStateCase } from './kept-state.js';

/**
 * Issue #2787 — what a return line credits on a corrective invoice, and what
 * the operator withheld on it.
 *
 * The first VAT invoice documents the sale at full value, so a return's
 * correction credits what was refunded for the line. What the operator
 * withheld stays in the goods' value, with its VAT: until a deduction can be
 * declared as damages (a later change), every withheld amount is a fee
 * included in the sale (issue #854), and the line names it.
 *
 * The withheld figure is the line's **effective** default less what was
 * approved: the cut the line ceiling made for complaint money settled before
 * the return is a price reduction the complaint already refunded, never a fee.
 */

/** What the operator withheld on a line. `fee` is the only kind until damages ship. */
export interface LineDeduction {
  kind: 'fee';
  /** Gross, two places. */
  amount: string;
}

/**
 * A return line's credit: what was approved, plus the complaint money on the
 * line a return that completes it folds in (Q-B). The fee is named, not
 * credited; absent when nothing was withheld.
 */
export function returnLineCredit(input: {
  approved: string;
  deduction?: LineDeduction;
  complaintMoney?: string;
}): { creditAmount: string; fee?: string } {
  const creditAmount = moneySum([approvedAmount(input.approved), approvedAmount(input.complaintMoney ?? '0')]);
  const fee = input.deduction ? approvedAmount(input.deduction.amount) : '0.00';
  return compareDecimals(fee, 0) > 0 ? { creditAmount, fee } : { creditAmount };
}

/** The effective default less what was approved, at two places, never below 0. */
export function withheldAmount(effective: string | number, approved: string | number): string {
  const withheld = moneyDifference(approvedAmount(effective), approvedAmount(approved));
  return compareDecimals(withheld, 0) > 0 ? roundHalfUp(withheld) : '0.00';
}

/** A case of the order, as the replay reads it. */
export interface WithheldReplayCase extends KeptStateCase {
  id: string;
  resolvedAt: Date | null;
}

/** A line of one of the order's cases, as `return_case_items` stores it. */
export interface WithheldReplayItem {
  id: string;
  returnCaseId: string;
  orderItemId: string;
  quantity: number;
  defaultRefundAmount: string;
  defaultDiscountAmount: string;
  approvedRefundAmount: string;
}

export interface WithheldReplayInput {
  order: RefundOrder;
  /** The return case whose lines are replayed. */
  caseId: string;
  cases: readonly WithheldReplayCase[];
  items: readonly WithheldReplayItem[];
}

/**
 * What each line of a settled return withheld, replayed from what its
 * settlement stored (a return settled before the first VAT invoice is
 * corrected after it, when the figure the settlement computed is gone).
 *
 * The effective default is the stored default bounded by the line ceiling as
 * it stood when the case was settled: the line's value less the stored
 * defaults of the returns and the money of the complaints settled strictly
 * before it (the ceiling of `effectiveDefaultRefunds`). With no complaint
 * money on the line, the stored default is the effective one.
 */
export function withheldOnReturnLines(input: WithheldReplayInput): Map<string, string> {
  const self = input.cases.find((c) => c.id === input.caseId);
  const settledAt = self?.resolvedAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const before = input.cases.filter(
    (c) => c.id !== input.caseId && c.resolvedAt != null && c.resolvedAt.getTime() < settledAt,
  );
  const kept = new Set(before.filter(entersKeptState).map((c) => c.id));
  const outside = new Set(before.filter(refundsOutsideKeptState).map((c) => c.id));

  const sumBy = (caseIds: Set<string>, amount: (it: WithheldReplayItem) => string) => {
    const out = new Map<string, string>();
    for (const it of input.items) {
      if (!caseIds.has(it.returnCaseId)) continue;
      out.set(it.orderItemId, moneySum([out.get(it.orderItemId) ?? '0', amount(it)]));
    }
    return out;
  };
  const keptDefaults = sumBy(kept, (it) => it.defaultRefundAmount);
  const complaintMoney = sumBy(outside, (it) => approvedAmount(it.approvedRefundAmount));

  const room = new Map<string, string>();
  const out = new Map<string, string>();
  for (const it of input.items.filter((i) => i.returnCaseId === input.caseId)) {
    const stored = approvedAmount(it.defaultRefundAmount);
    const money = complaintMoney.get(it.orderItemId) ?? '0';
    let effective = stored;
    if (compareDecimals(money, 0) > 0) {
      let left = room.get(it.orderItemId);
      if (left === undefined) {
        const ceiling = moneyDifference(
          moneyDifference(lineValue(input.order, it.orderItemId), keptDefaults.get(it.orderItemId) ?? '0'),
          money,
        );
        left = compareDecimals(ceiling, 0) < 0 ? '0.00' : ceiling;
      }
      effective = compareDecimals(stored, left) <= 0 ? stored : left;
      room.set(it.orderItemId, moneyDifference(left, effective));
    }
    out.set(it.id, withheldAmount(effective, it.approvedRefundAmount));
  }
  return out;
}
