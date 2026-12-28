import {
  compareDecimals,
  decimalProduct,
  decimalSum,
  freeLines,
  lineAmountHalfUp,
  lineGrossBounds,
  moneySum,
  roundHalfUp,
  shareByWeight,
  vatByRate,
  type CartLine,
} from '@endora-commerce/contracts';
import type { DiscountResult } from '../actions/types.js';

/** Amounts here are integers: a grosz has `GROSZ` units, so an exact gross needs no rounding. */
const PLACES = 8;
const GROSZ = 10n ** BigInt(PLACES - 2);

interface DiscountedLine {
  /** The line's net at two places, as the order stores it. */
  readonly net: string;
  readonly rate: string;
  /** Its gross before rounding. */
  readonly exact: bigint;
  /** The most it can lose: its exact gross, up to the grosz above. */
  readonly most: bigint;
  /** Less than a grosz of the line is left once this is taken. */
  readonly least: bigint;
  /** What the discounts so far took off it. */
  taken: bigint;
}

/**
 * Issue #926 — what each promotion takes off each line of the cart, in gross.
 *
 * It opens with the exact gross of each line, and with the gross of each rate
 * the discounts are capped at (`linesGross`). `take` lowers them by one discount
 * and answers how much came off. A line is free once less than a grosz of it is
 * left (`freeLines`, the rule the order's nets are worked out by), and a free
 * line takes no further discount. A repeated calculation gives the same shares.
 */
export class LineDiscounts {
  readonly #lines: DiscountedLine[];
  /** What is left of each rate's gross. */
  readonly #left = new Map<string, bigint>();

  constructor(private readonly lines: readonly CartLine[]) {
    this.#lines = lines.map((l) => {
      const own = { net: lineAmountHalfUp(l.unitPrice.amount, l.quantity), rate: l.taxRate ?? 0 };
      const bounds = lineGrossBounds(own, 'fraction');
      return {
        net: own.net,
        rate: vatByRate([own], 'fraction').rows[0]!.rate,
        exact: units(decimalProduct(own.net, decimalSum(1, own.rate))),
        most: units(bounds.most),
        least: units(bounds.least),
        taken: 0n,
      };
    });
    for (const row of vatByRate(this.#lines, 'fraction').rows) this.#left.set(row.rate, units(row.gross));
  }

  /** What the discounts so far take off each line. */
  get taken(): number[] {
    return this.#lines.map((l) => Number(money(l.taken)));
  }

  /**
   * Take `amount` off the lines the discount is aimed at, by `weights` (exact
   * grosses), and answer what was really taken. A discount never goes beyond the
   * lines it applies to: what they no longer hold, because an earlier promotion
   * took it, is not taken. No weights: off the whole cart.
   */
  take(amount: number, weights?: ReadonlyArray<string | number>): number {
    const asked = units(roundHalfUp(amount));
    const free = this.#free();
    const weightOf = (i: number): bigint => (weights ? units(weights[i] ?? 0) : this.#rest(i));
    const aimed = this.#lines.flatMap((line, i) =>
      !free[i] && weightOf(i) > 0n && this.#left.get(line.rate)! > 0n ? [{ i, rate: line.rate, weight: weightOf(i) }] : [],
    );
    if (asked <= 0n || aimed.length === 0) return 0;

    const rates = [...new Set(aimed.map((a) => a.rate))].map((rate) => {
      const own = aimed.filter((a) => a.rate === rate);
      const all = this.#lines.every((l, i) => l.rate !== rate || free[i] || own.some((a) => a.i === i));
      const left = this.#left.get(rate)!;
      // The whole of what its lines hold; the rate's own gross once nothing else is left there.
      return { rate, own, holds: all ? left : least(left, toGrosz(sum(own.map((a) => this.#rest(a.i))))) };
    });
    const before = this.#lines.map((l) => l.taken);
    const rests = this.#lines.map((_, i) => this.#rest(i));
    if (asked >= sum(rates.map((r) => r.holds))) {
      for (const { own, holds } of rates) this.#place(own.map((a) => ({ i: a.i, share: this.#rest(a.i) })), holds);
    } else if (weights && asked === this.#wholeOf(weights)) {
      // Free units: every line gives its own, and no other line stands in for one that is free already.
      for (const { own, holds } of rates) {
        const shares = own.map((a) => {
          const rest = this.#rest(a.i);
          // The last units of a line some of whose units are free already may be a grosz of rounding away from the rest.
          const nothing = this.#lines[a.i]!.taken > 0n ? GROSZ : GROSZ - 1n;
          return { i: a.i, share: rest - a.weight <= nothing ? rest : a.weight };
        });
        // Free down to the last of what is left of them: the whole of it, or a grosz of rounding would stay on a free line.
        const isAll = shares.every((s) => s.share === this.#rest(s.i));
        this.#place(shares, isAll ? holds : least(holds, toGrosz(sum(shares.map((s) => s.share)))));
      }
    } else {
      this.#spread(asked, rates);
    }
    for (const { rate, own } of rates) this.#keepWhatIsLeft(rate, own.map((a) => a.i), (i) => weightOf(i) < rests[i]!);
    return Number(money(sum(this.#lines.map((l, i) => l.taken - before[i]!))));
  }

  /** The weights an action's answer names, or `undefined` for a discount on the whole cart. */
  weightsOf(result: DiscountResult): ReadonlyArray<string | number> | undefined {
    if (result.lineWeights) return result.lineWeights;
    if (!result.perLine?.length) return undefined;
    const weights = this.lines.map(() => '0.00');
    for (const named of result.perLine) {
      const own = this.lines.map((l, i) =>
        l.productId === named.productId && l.variantId === named.variantId ? money(toGrosz(this.#rest(i))) : '0.00',
      );
      if (own.every((w) => compareDecimals(w, 0) === 0)) continue;
      shareByWeight(named.amount, own).forEach((share, i) => {
        weights[i] = moneySum([weights[i]!, share]);
      });
    }
    return weights;
  }

  #free(): boolean[] {
    return freeLines(this.#lines.map((l) => ({ net: l.net, rate: l.rate, discount: money(l.taken) })), 'fraction');
  }

  /** What is left of a line, exact, never below 0. */
  #rest(i: number): bigint {
    const { exact, taken } = this.#lines[i]!;
    return exact > taken ? exact - taken : 0n;
  }

  /** What the weights come to when the discount is the whole of them: per rate, rounded once. */
  #wholeOf(weights: ReadonlyArray<string | number>): bigint {
    const byRate = new Map<string, bigint>();
    this.#lines.forEach((l, i) => byRate.set(l.rate, (byRate.get(l.rate) ?? 0n) + units(weights[i] ?? 0)));
    return sum([...byRate.values()].map(toGrosz));
  }

  /** A part of what the lines hold: by weight, and what a line no longer holds by weight over the others. */
  #spread(asked: bigint, rates: ReadonlyArray<{ own: ReadonlyArray<{ i: number; rate: string; weight: bigint }>; holds: bigint }>): void {
    const shares = new Map<number, bigint>();
    let open = rates.flatMap((r) => r.own);
    let amount = asked;
    while (open.length > 0) {
      const all = sum(open.map((a) => a.weight));
      const emptied = open.filter((a) => (amount * a.weight) / all >= this.#rest(a.i));
      if (emptied.length === 0) {
        for (const a of open) shares.set(a.i, (amount * a.weight) / all);
        break;
      }
      for (const a of emptied) {
        shares.set(a.i, this.#rest(a.i));
        amount -= this.#rest(a.i);
      }
      open = open.filter((a) => !emptied.includes(a));
    }
    // A rate whose lines are all emptied gives the whole of what they hold; the others share the groszy.
    // Told apart before anything is taken: a line emptied here has nothing left, and would look like a part.
    const whole = new Set(rates.filter((r) => r.own.every((a) => shares.get(a.i) === this.#rest(a.i))));
    let rest = asked;
    for (const r of whole) {
      const taken = least(r.holds, rest);
      this.#place(r.own.map((a) => ({ i: a.i, share: shares.get(a.i)! })), taken);
      rest -= taken;
    }
    this.#place(rates.filter((r) => !whole.has(r)).flatMap((r) => r.own.map((a) => ({ i: a.i, share: shares.get(a.i)! }))), rest);
  }

  /**
   * Take `total` off the lines by their exact shares, which add up to it but for
   * the rounding. Lines the shares empty are rounded together, per rate, so a
   * free line does not lend its rounding to one that is still paid for.
   */
  #place(shares: ReadonlyArray<{ i: number; share: bigint }>, total: bigint): void {
    const emptied = shares.filter((s) => s.share === this.#rest(s.i));
    if (emptied.length === shares.length) return this.#fill(shares, total);
    const others = shares.filter((s) => !emptied.includes(s));
    const rateOf = (s: { i: number }) => this.#lines[s.i]!.rate;
    let rest = total;
    for (const rate of new Set(emptied.map(rateOf))) {
      const own = emptied.filter((s) => rateOf(s) === rate);
      const whole = least(rest, toGrosz(sum(own.map((s) => s.share))));
      this.#fill(own, whole);
      rest -= whole;
    }
    this.#fill(others, rest);
  }

  /** Each share to the grosz below, and the groszy left over to the largest remainders, a tie to the earlier line. */
  #fill(shares: ReadonlyArray<{ i: number; share: bigint }>, total: bigint): void {
    let rest = total;
    const move = (i: number, amount: bigint) => {
      const line = this.#lines[i]!;
      line.taken += amount;
      this.#left.set(line.rate, this.#left.get(line.rate)! - amount);
      rest -= amount;
    };
    for (const { i, share } of shares) move(i, least(share - (share % GROSZ), least(rest, this.#left.get(this.#lines[i]!.rate)!)));
    const byRemainder = [...shares].sort((a, b) => Number(b.share % GROSZ) - Number(a.share % GROSZ) || a.i - b.i);
    // A line past its own gross only where the rounding of its rate leaves no other place.
    for (const within of [true, false]) {
      for (let moved = true; rest > 0n && moved; ) {
        moved = false;
        for (const { i } of byRemainder) {
          const line = this.#lines[i]!;
          if (rest <= 0n || this.#left.get(line.rate)! <= 0n || (within && line.taken >= line.most)) continue;
          move(i, GROSZ);
          moved = true;
        }
      }
    }
  }

  /**
   * What a discount leaves of a rate has to stand on one of its lines. Where
   * every line has less than a grosz left, though together they have more, one
   * line the discount took a part of keeps it and the others take its place.
   */
  #keepWhatIsLeft(rate: string, touched: readonly number[], inPart: (i: number) => boolean): void {
    const own = this.#lines.filter((l) => l.rate === rate);
    if (this.#left.get(rate)! < 2n * GROSZ || own.some((l) => l.taken < l.least)) return;
    const left = (l: DiscountedLine) => l.exact - l.taken;
    for (const keeper of touched.filter(inPart).map((i) => this.#lines[i]!).sort((a, b) => Number(left(b) - left(a)))) {
      let extra = keeper.taken - keeper.least + GROSZ;
      const others = touched.map((i) => this.#lines[i]!).filter((l) => l !== keeper);
      if (keeper.least < GROSZ || sum(others.map((l) => (l.most > l.taken ? l.most - l.taken : 0n))) < extra) continue;
      keeper.taken -= extra;
      for (const other of others) {
        const more = other.most > other.taken ? least(extra, other.most - other.taken) : 0n;
        other.taken += more;
        extra -= more;
      }
      return;
    }
  }
}

/** A decimal as an integer number of units. */
function units(value: string | number): bigint {
  const text = decimalSum(value);
  const [whole = '0', fraction = ''] = text.replace('-', '').split('.');
  const digits = BigInt(whole + fraction.slice(0, PLACES).padEnd(PLACES, '0'));
  return text.startsWith('-') ? -digits : digits;
}

/** Whole groszy as a decimal of two places. */
function money(value: bigint): string {
  const groszy = String(value / GROSZ).padStart(3, '0');
  return `${groszy.slice(0, -2)}.${groszy.slice(-2)}`;
}

/** Half-up to the grosz. */
function toGrosz(value: bigint): bigint {
  return ((value + GROSZ / 2n) / GROSZ) * GROSZ;
}

function sum(values: readonly bigint[]): bigint {
  return values.reduce((a, b) => a + b, 0n);
}

function least(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}
