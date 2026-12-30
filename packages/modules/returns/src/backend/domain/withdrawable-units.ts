import {
  compareDecimals,
  decimalProduct,
  moneyDifference,
  moneySum,
  quotientHalfUp,
  roundHalfUp,
} from '@endora-commerce/contracts';
import { VOID_STATUS_CODES, type KeptStateCase } from './kept-state.js';

/**
 * Which units of an order line a consumer may still withdraw from, and what a price
 * reduction takes off their refund — pure domain (issue #905, coordinator's ruling on units
 * under a complaint).
 *
 * | What became of the unit | Can it be withdrawn from | Is it back when the whole order is |
 * | --- | --- | --- |
 * | in a live return, however it was settled | no | as every return: when it was settled for money |
 * | complaint rejected or cancelled | yes | when it is withdrawn |
 * | complaint settled by a replacement or a repair | yes | when it is withdrawn |
 * | complaint settled with less money than the units cost | yes, for the paid value less the reduction | when it is withdrawn |
 * | complaint settled with what the units cost, or more | no | yes: its price was given back |
 * | complaint not settled yet | not online; the shop is asked | no |
 *
 * This counts for a consumer's withdrawal only. Any other return, and any complaint, keeps
 * counting every unit of a live case as taken.
 */

/** One line of one of the order's cases. `amount` is what was approved for it. */
export interface CaseUnits extends KeptStateCase {
  orderItemId: string;
  quantity: number;
  amount: string;
}

/** A price reduction: `amount` paid for `quantity` units the customer kept. */
export interface PriceReduction {
  readonly quantity: number;
  readonly amount: string;
}

export interface LineUnits {
  /** Units a withdrawal may still name. */
  readonly withdrawable: number;
  /** Units in a complaint that is not settled. */
  readonly underComplaint: number;
  /** Units a complaint gave the whole price back for. */
  readonly refundedInFull: number;
  /** Units in the order's live returns. */
  readonly returned: number;
  /** The price reductions of the line, in the order of the cases. */
  readonly reductions: readonly PriceReduction[];
}

/** The units of a line of `purchasedQty` that cost `paid` together; `cases` in the order they were filed. */
export function lineUnits(line: { orderItemId: string; purchasedQty: number; paid: string }, cases: readonly CaseUnits[]): LineUnits {
  const own = cases.filter((c) => c.orderItemId === line.orderItemId && !VOID_STATUS_CODES.has(c.statusCode));
  let returned = 0;
  let underComplaint = 0;
  let refundedInFull = 0;
  const reductions: PriceReduction[] = [];
  const moneyOf: string[] = [];
  for (const c of own) {
    if (c.kind === 'return') returned += c.quantity;
    else if (c.resolutionType == null) underComplaint += c.quantity;
    else if (c.resolutionType === 'refund' || c.resolutionType === 'credit') {
      moneyOf.push(c.amount);
      const cost = quotientHalfUp(decimalProduct(line.paid, c.quantity), line.purchasedQty);
      if (compareDecimals(c.amount, 0) <= 0) continue;
      if (compareDecimals(c.amount, cost) >= 0) refundedInFull += c.quantity;
      else reductions.push({ quantity: c.quantity, amount: c.amount });
    }
  }
  // Several reductions that together come to the whole price of the line leave nothing to give back.
  if (compareDecimals(line.paid, 0) > 0 && compareDecimals(moneySum(['0', ...moneyOf]), line.paid) >= 0) {
    refundedInFull = Math.max(refundedInFull, line.purchasedQty - returned - underComplaint);
  }
  return {
    withdrawable: Math.max(0, line.purchasedQty - returned - underComplaint - refundedInFull),
    underComplaint,
    refundedInFull,
    returned,
    reductions,
  };
}

/**
 * What the reductions take off `quantity` units withdrawn after `before` others of the line came
 * back. Units without a reduction are taken first: nobody can tell the units apart, and this
 * favours the customer. A reduction is shared evenly over its units, the last one takes what the
 * rounding left.
 */
export function reductionOn(
  units: Pick<LineUnits, 'reductions'> & { readonly purchasedQty: number; readonly unavailable: number },
  before: number,
  quantity: number,
): string {
  const reduced = units.reductions.reduce((sum, r) => sum + r.quantity, 0);
  const clean = Math.max(0, units.purchasedQty - units.unavailable - reduced);
  return moneyDifference(carriedBy(units.reductions, before + quantity - clean), carriedBy(units.reductions, before - clean));
}

/** What the first `count` reduced units carry, the oldest reduction first. */
function carriedBy(reductions: readonly PriceReduction[], count: number): string {
  const parts = ['0'];
  let left = count;
  for (const r of reductions) {
    if (left <= 0) break;
    parts.push(left >= r.quantity ? r.amount : roundHalfUp(evenShare(r) * left));
    left -= r.quantity;
  }
  return moneySum(parts);
}

/** The even share of one unit, rounded down to a cent, so that the last unit's is never below it. */
const evenShare = ({ amount, quantity }: PriceReduction): number => Math.floor(Math.round(Number(amount) * 100) / quantity) / 100;
