import {
  compareDecimals,
  decimalProduct,
  decimalSum,
  lineAmountHalfUp,
  moneySum,
  percentOfHalfUp,
  roundHalfUp,
  vatByRate,
  type CartLine,
} from '@endora-commerce/contracts';

/**
 * Round to 2 decimal places (money), half-up on the value's decimal digits
 * (issue #417). A number is read as its shortest decimal, so a sum or a
 * difference of two-place amounts rounds to the two places it stands for;
 * `Math.round(value * 100) / 100` rounded the binary double.
 */
export function round2(value: number | string): number {
  return Number(roundHalfUp(value));
}

/** `percent` % of an amount, half-up on the exact decimal product (10 % of 1.45 is 0.15). */
export function percentOf(amount: number | string, percent: number | string): number {
  return Number(percentOfHalfUp(amount, percent));
}

/** `count × amount`, exactly, at two places. */
export function times(count: number, amount: number | string): number {
  return Number(roundHalfUp(decimalProduct(count, amount)));
}

/**
 * The sum of the lines' `unit price × quantity`, exact, at two places — the
 * one subtotal the engine computes (`applyToCart`, a line-scoped base). On
 * doubles 0.01 + 2.34 is 2.3499999999999996, and 10 % of it rounded to 0.23.
 */
export function linesSubtotal(lines: readonly CartLine[]): number {
  return Number(moneySum(lines.map((l) => lineAmountHalfUp(l.unitPrice.amount, l.quantity))));
}

/**
 * What the buyer pays for the lines (issue #1350): the gross under the one VAT
 * method, `vatByRate` — per rate, the VAT on the sum of the line nets, rounded
 * once — the figure the cart and the order charge for the goods. A line with
 * no `taxRate` carries no VAT.
 */
export function linesGross(lines: readonly CartLine[]): number {
  return Number(
    vatByRate(
      lines.map((l) => ({ net: lineAmountHalfUp(l.unitPrice.amount, l.quantity), rate: l.taxRate ?? 0 })),
      'fraction',
    ).gross,
  );
}

/** One line's gross before rounding, `net × (1 + rate)`: how much of a discount it takes beside others (issue #926). */
export function lineGrossExact(line: CartLine): number {
  return Number(decimalProduct(lineAmountHalfUp(line.unitPrice.amount, line.quantity), decimalSum(1, line.taxRate ?? 0)));
}

/**
 * What the buyer pays for the units (issue #1350): the units' net prices summed
 * exactly and rounded once per line, as the order stores a line, then
 * `vatByRate` over those nets — so two free units at 29.50 and 23 % are 72.57, the rate's gross, not two
 * unit grosses of 36.29.
 */
export function unitsGross(units: readonly CartUnit[]): number {
  return Number(vatByRate([...unitNets(units).values()], 'fraction').gross);
}

/** The units' net per line of the cart, rounded once, with the line's rate. */
function unitNets(units: readonly CartUnit[]): Map<number, { net: string; rate: number }> {
  const byLine = new Map<number, CartUnit[]>();
  for (const u of units) {
    const own = byLine.get(u.line);
    if (own) own.push(u);
    else byLine.set(u.line, [u]);
  }
  return new Map([...byLine].map(([line, own]) => [line, { net: moneySum(own.map((u) => u.price)), rate: own[0]!.taxRate }]));
}

/** A single purchasable unit expanded from a cart line (one per quantity). */
export interface CartUnit {
  productId: string;
  variantId: string | null;
  /** The net unit price. */
  price: number;
  /** The line's VAT rate as a fraction; 0 when the line carries none. */
  taxRate: number;
  /** The index of the unit's line in the cart. */
  line: number;
}

/** Expand cart lines into individual units (one entry per quantity). */
export function expandUnits(lines: readonly CartLine[]): CartUnit[] {
  const units: CartUnit[] = [];
  for (const [index, line] of lines.entries()) {
    for (let i = 0; i < line.quantity; i += 1) {
      units.push({
        productId: line.productId,
        variantId: line.variantId,
        price: line.unitPrice.amount,
        taxRate: line.taxRate ?? 0,
        line: index,
      });
    }
  }
  return units;
}

/**
 * Orders units by what the buyer pays for one — the exact `net × (1 + rate)` —
 * ascending (issue #1350): the cheapest unit is the cheapest gross. Equal
 * grosses compare equal, so a stable sort keeps the cart's order on a tie.
 */
export function compareUnitGross(a: CartUnit, b: CartUnit): number {
  return compareDecimals(
    decimalProduct(a.price, decimalSum(1, a.taxRate)),
    decimalProduct(b.price, decimalSum(1, b.taxRate)),
  );
}

/**
 * The units' exact gross per line of the cart: the lines a discount aimed at
 * units belongs to (issue #926). Not rounded, so a free line's share is its own
 * gross to the grosz.
 */
export function unitWeights(units: readonly CartUnit[], lineCount: number): number[] {
  const nets = unitNets(units);
  return Array.from({ length: lineCount }, (_, line) => {
    const own = nets.get(line);
    return own ? Number(decimalProduct(own.net, decimalSum(1, own.rate))) : 0;
  });
}
