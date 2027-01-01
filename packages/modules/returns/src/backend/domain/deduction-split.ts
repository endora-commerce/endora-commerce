import { compareDecimals, moneyDifference, moneySum, roundHalfUp } from '@endora-commerce/contracts';
import type { DeductionKind } from '@endora-commerce/contracts';
import { approvedAmount, lineValue, type RefundOrder } from './refund-math.js';
import { entersKeptState, refundsOutsideKeptState, type KeptStateCase } from './kept-state.js';

/**
 * Issue #2787 — what a return line credits on a corrective invoice, and what
 * the operator withheld on it.
 *
 * The first VAT invoice documents the sale at full value, so a return's
 * correction credits what was refunded for the line. What the operator
 * withheld is one of two kinds, which the operator declares at settlement
 * (PR 3):
 *
 * - a **fee** stays in the goods' value, with its VAT (issue #854): the
 *   correction credits what was approved and names the fee;
 * - **damages** (or a contractual penalty) are outside VAT: the correction
 *   credits the goods in full, and a debit note documents the amount.
 *
 * The withheld figure is the line's **effective** default less what was
 * approved: the cut the line ceiling made for complaint money settled before
 * the return is a price reduction the complaint already refunded, never a
 * deduction.
 */

/** What the operator withheld on a line. */
export interface LineDeduction {
  kind: DeductionKind;
  /** Gross, two places. */
  amount: string;
}

/**
 * A return line's credit: what was approved, plus the complaint money on the
 * line a return that completes it folds in (Q-B), plus what was withheld as
 * damages. A fee is named, not credited; each is absent when it is 0.
 */
export function returnLineCredit(input: {
  approved: string;
  deduction?: LineDeduction;
  complaintMoney?: string;
}): { creditAmount: string; fee?: string; damages?: string } {
  const base = moneySum([approvedAmount(input.approved), approvedAmount(input.complaintMoney ?? '0')]);
  const withheld = input.deduction ? approvedAmount(input.deduction.amount) : '0.00';
  if (compareDecimals(withheld, 0) <= 0) return { creditAmount: base };
  if (input.deduction!.kind === 'damages') return { creditAmount: moneySum([base, withheld]), damages: withheld };
  return { creditAmount: base, fee: withheld };
}

/**
 * The deduction a settled line stored, or — on a line settled before 0.117.0,
 * which stored none — a fee of the amount `replay` gives (D-3).
 */
export function storedDeduction(
  line: { deductionKind?: DeductionKind | null; deductionAmount?: string | null },
  replay: () => string,
): LineDeduction {
  if (line.deductionKind != null && line.deductionAmount != null) {
    return { kind: line.deductionKind, amount: approvedAmount(line.deductionAmount) };
  }
  return { kind: 'fee', amount: replay() };
}

/**
 * The kinds an amount withheld on a return line may be declared as. A refused
 * parcel was never delivered, so nothing withheld on it is a taxable fee: it
 * is damages, or a contractual penalty, for not taking delivery (accountant's
 * ruling of 2026-12-21).
 */
export function allowedDeductionKinds(rc: { deliveryRefused: boolean }): DeductionKind[] {
  return rc.deliveryRefused ? ['damages'] : ['fee', 'damages'];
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
