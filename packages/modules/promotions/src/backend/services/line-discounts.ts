import {
  allocateHalfUp,
  compareDecimals,
  decimalSum,
  lineAmountHalfUp,
  lineGrossBounds,
  lineGrossesPerRate,
  moneyDifference,
  moneySum,
  roundHalfUp,
  shareByWeight,
  vatByRate,
  type CartLine,
} from '@endora-commerce/contracts';
import type { DiscountResult } from '../actions/types.js';

/**
 * Issue #926 — what each promotion takes off each line of the cart, in gross.
 *
 * It opens with what the buyer pays for each line (`lineGrossesPerRate`), which
 * adds up to the goods' gross the discounts are capped at (`linesGross`).
 * `take` lowers them by one discount and answers how much came off: a line never
 * falls below 0.00, and a repeated calculation gives the same shares.
 */
export class LineDiscounts {
  /** What the buyer still pays for each line. It adds up, per rate, to the goods' gross left. */
  readonly #left: string[];
  readonly #taken: string[];
  /** The most a line can lose: its exact gross, up to the grosz above. */
  readonly #most: string[];
  /** Each line's rate, in one notation. */
  readonly #rates: string[];

  constructor(private readonly lines: readonly CartLine[]) {
    const nets = lines.map((l) => ({ net: lineAmountHalfUp(l.unitPrice.amount, l.quantity), rate: l.taxRate ?? 0 }));
    this.#left = lineGrossesPerRate(nets, 'fraction');
    this.#taken = lines.map(() => '0.00');
    this.#most = nets.map((l) => lineGrossBounds(l, 'fraction').most);
    this.#rates = nets.map((l) => vatByRate([l], 'fraction').rows[0]!.rate);
  }

  /** What the discounts so far take off each line. */
  get taken(): number[] {
    return this.#taken.map(Number);
  }

  /**
   * Take `amount` off the lines the discount is aimed at, by `weights` (exact
   * grosses), and answer what was really taken. A discount never goes beyond the
   * lines it applies to: what they no longer hold, because an earlier promotion
   * took it, is not taken. No weights: off the whole cart.
   */
  take(amount: number, weights?: ReadonlyArray<string | number>): number {
    const asked = roundHalfUp(amount);
    if (!weights) return this.#answer(asked, this.#spread(asked, this.#left));
    const aimed = weights.flatMap((weight, index) => (compareDecimals(weight, 0) > 0 ? [{ index, weight }] : []));
    if (aimed.length === 0) return 0;
    let rest = this.#place(asked, aimed);
    // Again by what is left of the aimed-at lines.
    rest = this.#spread(rest, this.#left.map((left, i) => (aimed.some((a) => a.index === i) ? left : '0.00')));
    return this.#answer(asked, rest);
  }

  #answer(asked: string, rest: string): number {
    return Number(moneyDifference(asked, rest));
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

  /** Each aimed-at line's share, at most what it can still lose; answers what found no place. */
  #place(amount: string, aimed: ReadonlyArray<{ index: number; weight: string | number }>): string {
    const shares = this.#wholeShares(amount, aimed) ?? shareByWeight(amount, aimed.map((a) => roundHalfUp(a.weight)));
    let rest = amount;
    aimed.forEach(({ index }, i) => {
      const taken = least(shares[i]!, this.#left[index]!);
      this.#move(index, index, taken);
      rest = moneyDifference(rest, taken);
      shares[i] = moneyDifference(shares[i]!, taken);
    });
    // A grosz of rounding may stand on another line of the rate: a free line takes it from there.
    aimed.forEach(({ index }, i) => {
      while (compareDecimals(shares[i]!, 0) > 0 && compareDecimals(this.#taken[index]!, this.#most[index]!) < 0) {
        const from = this.#richest(index);
        if (from === undefined) break;
        this.#move(from, index, '0.01');
        rest = moneyDifference(rest, '0.01');
        shares[i] = moneyDifference(shares[i]!, '0.01');
      }
    });
    return rest;
  }

  /**
   * The shares of a discount that takes the whole of the weights (free units):
   * per rate, each line's own gross to the grosz. `undefined` for one that takes
   * a part of them.
   */
  #wholeShares(amount: string, aimed: ReadonlyArray<{ index: number; weight: string | number }>): string[] | undefined {
    const byRate = new Map<string, number[]>();
    aimed.forEach(({ index }, i) => byRate.set(this.#rates[index]!, [...(byRate.get(this.#rates[index]!) ?? []), i]));
    const groups = [...byRate.values()].map((own) => {
      const weights = own.map((i) => aimed[i]!.weight);
      return { own, weights, gross: roundHalfUp(decimalSum(...weights)) };
    });
    if (compareDecimals(moneySum(groups.map((g) => g.gross)), amount) !== 0) return undefined;
    const shares: string[] = aimed.map(() => '0.00');
    for (const { own, weights, gross } of groups) {
      allocateHalfUp(gross, weights).forEach((share, i) => {
        shares[own[i]!] = share;
      });
    }
    return shares;
  }

  /** The line of the same rate the buyer still pays most for, or `undefined` when nothing is left at the rate. */
  #richest(index: number): number | undefined {
    let found: number | undefined;
    this.#left.forEach((left, i) => {
      if (this.#rates[i] !== this.#rates[index] || compareDecimals(left, 0) <= 0) return;
      if (found === undefined || compareDecimals(left, this.#left[found]!) > 0) found = i;
    });
    return found;
  }

  /** Take `amount` out of what is left of line `from`, as a discount on line `to`. */
  #move(from: number, to: number, amount: string): void {
    this.#left[from] = moneyDifference(this.#left[from]!, amount);
    this.#taken[to] = moneySum([this.#taken[to]!, amount]);
  }

  /** Spread by `weights`, each line at most what is left of it; answers what found no place. */
  #spread(amount: string, weights: readonly string[]): string {
    if (compareDecimals(amount, 0) === 0 || weights.every((w) => compareDecimals(w, 0) === 0)) return amount;
    let rest = amount;
    shareByWeight(amount, weights).forEach((share, i) => {
      const taken = least(share, this.#left[i]!);
      this.#move(i, i, taken);
      rest = moneyDifference(rest, taken);
    });
    return rest;
  }
}

function least(a: string, b: string): string {
  return compareDecimals(a, b) > 0 ? b : a;
}
