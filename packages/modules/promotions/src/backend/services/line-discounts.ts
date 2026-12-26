import {
  compareDecimals,
  lineAmountHalfUp,
  lineGrossesPerRate,
  moneyDifference,
  moneySum,
  roundHalfUp,
  shareByWeight,
  type CartLine,
} from '@endora-commerce/contracts';
import type { DiscountResult } from '../actions/types.js';

/**
 * Issue #926 — what each promotion takes off each line of the cart, in gross.
 *
 * It opens with what the buyer pays for each line (`lineGrossesPerRate`), which
 * adds up to the goods' gross the discounts are capped at (`linesGross`).
 * `take` lowers them by one discount and answers what came off each line: a
 * line never falls below 0.00, and a repeated calculation gives the same shares.
 */
export class LineDiscounts {
  readonly #left: string[];
  readonly #taken: string[];

  constructor(private readonly lines: readonly CartLine[]) {
    this.#left = lineGrossesPerRate(
      lines.map((l) => ({ net: lineAmountHalfUp(l.unitPrice.amount, l.quantity), rate: l.taxRate ?? 0 })),
      'fraction',
    );
    this.#taken = lines.map(() => '0.00');
  }

  /** What the discounts so far take off each line. */
  get taken(): number[] {
    return this.#taken.map(Number);
  }

  /**
   * Take `amount` off the lines the discount is aimed at, by `weights`; what
   * those lines no longer hold, because an earlier promotion took it, comes off
   * the whole cart. No weights: off the whole cart.
   */
  take(amount: number, weights?: ReadonlyArray<string | number>): void {
    let rest = roundHalfUp(amount);
    if (weights && weights.some((w) => compareDecimals(w, 0) > 0)) {
      rest = this.#spread(rest, weights.map((w) => roundHalfUp(w)));
      // Again by what is left of the aimed-at lines, then by what is left of all.
      rest = this.#spread(rest, this.#left.map((left, i) => (compareDecimals(weights[i] ?? 0, 0) > 0 ? left : '0.00')));
    }
    rest = this.#spread(rest, this.#left);
    if (compareDecimals(rest, 0) !== 0) throw new Error(`A discount of ${amount} exceeds the goods by ${rest}`);
  }

  /** The weights an action's answer names, or `undefined` for a discount on the whole cart. */
  weightsOf(result: DiscountResult): ReadonlyArray<string | number> | undefined {
    if (result.lineWeights) return result.lineWeights;
    if (!result.perLine?.length) return undefined;
    const weights = this.lines.map(() => '0.00');
    for (const named of result.perLine) {
      const own = this.lines.map((l, i) =>
        l.productId === named.productId && l.variantId === named.variantId ? this.#left[i]! : '0.00',
      );
      if (own.every((w) => compareDecimals(w, 0) === 0)) continue;
      shareByWeight(named.amount, own).forEach((share, i) => {
        weights[i] = moneySum([weights[i]!, share]);
      });
    }
    return weights;
  }

  /** Spread by `weights`, each line at most what is left of it; answers what found no place. */
  #spread(amount: string, weights: readonly string[]): string {
    if (compareDecimals(amount, 0) === 0 || weights.every((w) => compareDecimals(w, 0) === 0)) return amount;
    let placed = '0.00';
    shareByWeight(amount, weights).forEach((share, i) => {
      const taken = compareDecimals(share, this.#left[i]!) > 0 ? this.#left[i]! : share;
      this.#left[i] = moneyDifference(this.#left[i]!, taken);
      this.#taken[i] = moneySum([this.#taken[i]!, taken]);
      placed = moneySum([placed, taken]);
    });
    return moneyDifference(amount, placed);
  }
}
