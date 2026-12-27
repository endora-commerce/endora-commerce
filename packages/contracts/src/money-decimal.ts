/**
 * Exact decimal money arithmetic — issue #417, the sibling of
 * `price-book-decimal.ts` for the amounts that are *computed* from prices
 * rather than read from a price book: a line's net, its tax and its gross, an
 * order's and an invoice's totals, a correction's net backed out of a credited
 * gross, a percentage discount, a refund, an available credit.
 *
 * Every one of those used to be computed on doubles and rounded with
 * `Number#toFixed(2)` or `Math.round(x * 100) / 100`, which round the binary
 * value: 29.50 × 1.23 is the double 36.28499…, so an invoice line read 36.28
 * where the exact gross is 36.285 and half-up gives 36.29
 * (`specs/pricing/worked-examples.md` §10.16 and §10.17).
 *
 * Here every value is read as the decimal it is written as — a string
 * verbatim, a number as the shortest decimal that round-trips it
 * ({@link decimalText}) — and carried as an integer with a scale, so a sum or a
 * product is exact and the one rounding, half-up (half away from zero for a
 * negative amount), happens where the caller says. All results are decimal
 * strings: a two-place string read with `Number` is the nearest double to that
 * decimal, which `toFixed(2)`, `Intl.NumberFormat` and `String` all write back
 * as the same two places, so a caller that has to publish a number may.
 *
 * The minor unit is two places: every money **amount** column in the platform
 * is `numeric(…, 2)` and no currency with another minor unit is supported, so
 * `places` defaults to 2 rather than being looked up per currency. A **unit
 * price** is not an amount: it is carried at four places, unrounded, from the
 * price book to the invoice line (`numeric(14,4)` everywhere, owner ruling of
 * 2026-10-25), and only the line value, `unit × quantity`, is rounded to two —
 * once, by {@link lineAmountHalfUp} (`specs/pricing/worked-examples.md` §10.18).
 * No dependency (Constitution IV).
 */
import { decimalText } from './price-book-decimal.js';

/** `digits / 10^scale`, signed. */
interface Exact {
  readonly digits: bigint;
  readonly scale: number;
}

const SIGNED_DECIMAL = /^([+-])?(\d+)(?:\.(\d+))?$/;

function exact(value: string | number): Exact {
  const text = decimalText(value);
  const match = SIGNED_DECIMAL.exec(text);
  if (!match) throw new Error(`Not a decimal amount: "${String(value)}"`);
  const fraction = match[3] ?? '';
  const magnitude = BigInt(match[2]! + fraction);
  return { digits: match[1] === '-' ? -magnitude : magnitude, scale: fraction.length };
}

function rescale(value: Exact, scale: number): bigint {
  return value.digits * 10n ** BigInt(scale - value.scale);
}

function render(value: Exact): string {
  const negative = value.digits < 0n;
  const abs = (negative ? -value.digits : value.digits).toString().padStart(value.scale + 1, '0');
  const whole = abs.slice(0, abs.length - value.scale);
  const fraction = value.scale > 0 ? `.${abs.slice(abs.length - value.scale)}` : '';
  return `${negative ? '-' : ''}${whole}${fraction}`;
}

/** `numerator / denominator` rounded half away from zero; the denominator is positive. */
function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  const negative = numerator < 0n;
  const abs = negative ? -numerator : numerator;
  const quotient = (2n * abs + denominator) / (2n * denominator);
  return negative ? -quotient : quotient;
}

function round(value: Exact, places: number): Exact {
  if (value.scale <= places) return { digits: rescale(value, places), scale: places };
  const digits = divideHalfUp(value.digits, 10n ** BigInt(value.scale - places));
  return { digits, scale: places };
}

function sum(values: ReadonlyArray<string | number>): Exact {
  const parsed = values.map(exact);
  const scale = parsed.reduce((max, v) => Math.max(max, v.scale), 0);
  return { digits: parsed.reduce((acc, v) => acc + rescale(v, scale), 0n), scale };
}

function product(a: Exact, b: Exact): Exact {
  return { digits: a.digits * b.digits, scale: a.scale + b.scale };
}

/** A rate as a fraction: `23` in percent is `0.23`. */
function rateFraction(rate: string | number, unit: 'fraction' | 'percent'): Exact {
  const parsed = exact(rate);
  if (parsed.digits < 0n) throw new Error(`Not a non-negative rate: "${String(rate)}"`);
  return unit === 'percent' ? { digits: parsed.digits, scale: parsed.scale + 2 } : parsed;
}

function checkPlaces(places: number): number {
  if (!Number.isInteger(places) || places < 0) throw new Error(`Not a number of places: ${places}`);
  return places;
}

/**
 * A decimal rounded to `places` (default two) **half-up on its decimal
 * digits**, half away from zero for a negative value, with exactly `places`
 * fractional digits; `-0.00` is written `0.00`. `roundHalfUp(x)` and
 * `roundAmountHalfUp(x)` agree on every input.
 */
export function roundHalfUp(value: string | number, places = 2): string {
  const rounded = round(exact(value), checkPlaces(places));
  return render(rounded.digits === 0n ? { digits: 0n, scale: rounded.scale } : rounded);
}

/** The exact sum of decimals, unrounded. */
export function decimalSum(...values: ReadonlyArray<string | number>): string {
  return render(sum(values));
}

/** The exact difference `a − b`, unrounded. */
export function decimalDifference(a: string | number, b: string | number): string {
  const x = exact(a);
  const y = exact(b);
  const scale = Math.max(x.scale, y.scale);
  return render({ digits: rescale(x, scale) - rescale(y, scale), scale });
}

/** The exact product `a × b`, unrounded. */
export function decimalProduct(a: string | number, b: string | number): string {
  return render(product(exact(a), exact(b)));
}

/** Numeric comparison of two signed decimals of any scale: −1, 0 or 1. */
export function compareDecimals(a: string | number, b: string | number): -1 | 0 | 1 {
  const x = exact(a);
  const y = exact(b);
  const scale = Math.max(x.scale, y.scale);
  const left = rescale(x, scale);
  const right = rescale(y, scale);
  return left < right ? -1 : left > right ? 1 : 0;
}

/** The sum of money amounts, rounded half-up to `places` once, at the end. */
export function moneySum(values: ReadonlyArray<string | number>, places = 2): string {
  return roundHalfUp(render(sum(values)), places);
}

/** `a − b` for money amounts, rounded half-up to `places`. */
export function moneyDifference(a: string | number, b: string | number, places = 2): string {
  return roundHalfUp(decimalDifference(a, b), places);
}

/**
 * A line's amount: `unit price × quantity`, rounded half-up to `places` — **the
 * rounding point** of a unit price (owner ruling of 2026-10-25). The unit price
 * is the four-place one the line carries, never a two-place rounding of it:
 * 0.0125 × 10 000 is 125.00, and 0.0150 × 3 is 0.045, so 0.05.
 */
export function lineAmountHalfUp(unitPrice: string | number, quantity: string | number, places = 2): string {
  return roundHalfUp(decimalProduct(unitPrice, quantity), places);
}

/** The places a unit price is carried at: `numeric(14,4)` from the price book to the invoice line. */
export const UNIT_PRICE_PLACES = 4;

/**
 * A unit price at its four places (owner ruling of 2026-10-25): a resolver
 * amount, an agreed or a typed price, written the way `numeric(14,4)` stores
 * it. Nothing is lost for a value of at most four places — `0.0125` stays
 * `0.0125`, `1.5` becomes `1.5000` — and a value with more is read at four,
 * half-up. What a cart line, an order line, a quote line and an invoice line
 * carry; never round a unit price to two places.
 */
export function unitPriceHalfUp(value: string | number): string {
  return roundHalfUp(value, UNIT_PRICE_PLACES);
}

/**
 * How many fraction digits a unit price is **shown** with — the one display
 * rule (owner ruling of 2026-10-25): two when its third and fourth places are
 * zero (`1.50`), otherwise its significant places, up to four (`0.0125`,
 * `1.505`). A line value and a total always show two; this is for a unit price
 * only. Every money formatter (the admin's and the storefront's `formatMoney`,
 * the documents, the e-mails) asks this.
 */
export function unitPriceFractionDigits(value: string | number): 2 | 3 | 4 {
  const fraction = (unitPriceHalfUp(value).split('.')[1] ?? '').replace(/0+$/, '');
  return fraction.length <= 2 ? 2 : (fraction.length as 3 | 4);
}

/** A unit price as a decimal string at its display places ({@link unitPriceFractionDigits}): `0.0125`, `1.50`, `1.505`. */
export function unitPriceDisplayText(value: string | number): string {
  return roundHalfUp(unitPriceHalfUp(value), unitPriceFractionDigits(value));
}

/**
 * The gross of a **unit** price, for display beside a net one: the exact
 * `net × (1 + rate)` rounded half-up to two places when the net shows two
 * (`29.50` at 23 % is `36.29`, §10.16 G1), and to four when the net carries a
 * sub-cent place (`0.0125` at 23 % is `0.015375`, so `0.0154`) — a gross unit
 * price of a sub-cent net rounded to the cent would misstate it by up to a
 * third. Informational: a document's gross is computed from its line nets
 * (`vatByRate`), never from this. `unit` is `percent` (`23`) unless said.
 */
export function grossUnitPriceHalfUp(
  net: string | number,
  rate: string | number,
  unit: 'fraction' | 'percent' = 'percent',
): string {
  const places = unitPriceFractionDigits(net) === 2 ? 2 : UNIT_PRICE_PLACES;
  return grossFromNetHalfUp(unitPriceHalfUp(net), rate, unit, places);
}

/**
 * The net unit prices whose {@link grossUnitPriceHalfUp} may lie between `min` and
 * `max`, at the four places a unit price is stored with: every match is inside,
 * and so may be a few that are not, because the gross is rounded. It narrows a
 * read by an index; the exact gross then decides. `rate` is a fraction.
 */
export function netRangeOfGrossUnitRange(
  gross: { min?: string; max?: string },
  rate: string | number,
): { min?: string; max?: string } {
  const factor = rateFraction(rate, 'fraction');
  const one = 10n ** BigInt(factor.scale);
  const divisor = one + factor.digits;
  // Half a grosz each way is the widest the rounding moves a gross.
  const net = (bound: string, slack: bigint, up: bigint): string => {
    const units = round(exact(bound), UNIT_PRICE_PLACES).digits + slack;
    if (units <= 0n) return '0';
    return render({ digits: (units * one + up * (divisor - 1n)) / divisor, scale: UNIT_PRICE_PLACES });
  };
  return {
    ...(gross.min !== undefined ? { min: net(gross.min, -51n, 0n) } : {}),
    ...(gross.max !== undefined ? { max: net(gross.max, 51n, 1n) } : {}),
  };
}

/**
 * The tax on a net amount: `net × rate`, rounded half-up on the exact product.
 * The rate is a fraction (`0.23`, as orders, invoices and the tax resolver
 * carry it) or a percentage (`23`) — said explicitly, because the two differ
 * by a factor of a hundred and `grossAmountHalfUp` defaults to percent.
 */
export function taxAmountHalfUp(
  net: string | number,
  rate: string | number,
  unit: 'fraction' | 'percent',
  places = 2,
): string {
  return render(round(product(exact(net), rateFraction(rate, unit)), checkPlaces(places)));
}

/**
 * The exact, unrounded tax on a net amount, for a total that rounds the sum of
 * its lines' taxes once (the order's rule) rather than each line's.
 */
export function taxAmountExact(net: string | number, rate: string | number, unit: 'fraction' | 'percent'): string {
  return render(product(exact(net), rateFraction(rate, unit)));
}

/**
 * The gross of a net amount: `net × (1 + rate)`, rounded half-up on the exact
 * product. The net may be negative (a discount line), which rounds half away
 * from zero. On a non-negative net this is `grossAmountHalfUp`.
 */
export function grossFromNetHalfUp(
  net: string | number,
  rate: string | number,
  unit: 'fraction' | 'percent',
  places = 2,
): string {
  const factor = rateFraction(rate, unit);
  const onePlusRate: Exact = { digits: 10n ** BigInt(factor.scale) + factor.digits, scale: factor.scale };
  return render(round(product(exact(net), onePlusRate), checkPlaces(places)));
}

/**
 * `dividend / divisor`, rounded half-up to `places` on the exact quotient —
 * a unit price backed out of a line amount and a quantity, for one. The
 * divisor is non-zero.
 */
export function quotientHalfUp(dividend: string | number, divisor: string | number, places = 2): string {
  const x = exact(dividend);
  const y = exact(divisor);
  if (y.digits === 0n) throw new Error('Division by zero');
  const p = checkPlaces(places);
  // x / y = (x.digits / 10^x.scale) / (y.digits / 10^y.scale); scaled to 10^p.
  let numerator = x.digits * 10n ** BigInt(y.scale + p);
  let denominator = y.digits * 10n ** BigInt(x.scale);
  if (denominator < 0n) {
    numerator = -numerator;
    denominator = -denominator;
  }
  return render({ digits: divideHalfUp(numerator, denominator), scale: p });
}

/**
 * The net inside a gross amount: `gross / (1 + rate)`, rounded half-up on the
 * exact quotient — what a correction credits net when it is given a gross.
 */
export function netFromGrossHalfUp(
  gross: string | number,
  rate: string | number,
  unit: 'fraction' | 'percent',
  places = 2,
): string {
  const factor = rateFraction(rate, unit);
  const onePlusRate = render({ digits: 10n ** BigInt(factor.scale) + factor.digits, scale: factor.scale });
  return quotientHalfUp(gross, onePlusRate, places);
}

/** `amount × percent / 100`, rounded half-up on the exact product — a percentage discount. */
export function percentOfHalfUp(amount: string | number, percent: string | number, places = 2): string {
  const p = exact(percent);
  return render(round(product(exact(amount), { digits: p.digits, scale: p.scale + 2 }), checkPlaces(places)));
}

/**
 * How many whole `step`s fit in `amount` — `floor(amount / step)` on the exact
 * quotient, for a non-negative amount and a positive step ("for every 100.00
 * spent"). On doubles, `Math.floor(0.3 / 0.1)` is 2.
 */
export function wholeMultiples(amount: string | number, step: string | number): number {
  const x = exact(amount);
  const y = exact(step);
  if (x.digits < 0n) throw new Error(`Not a non-negative amount: "${String(amount)}"`);
  if (y.digits <= 0n) throw new Error(`Not a positive step: "${String(step)}"`);
  const scale = Math.max(x.scale, y.scale);
  return Number(rescale(x, scale) / rescale(y, scale));
}

/** A rate as a fraction with no trailing zeros — the key two notations of one rate share. */
function rateKey(rate: Exact): Exact {
  let { digits, scale } = rate;
  while (scale > 0 && digits % 10n === 0n) {
    digits /= 10n;
    scale -= 1;
  }
  return { digits, scale };
}

/**
 * `total` shared over `weights`, in cents: each share is `floor(total × w / Σw)`
 * and the cents left over go one at a time to the largest remainders, a tie to
 * the earlier one. The shares add up to `total` exactly, and where
 * `total ≤ Σweights` no share exceeds its weight — so a discount spread by what
 * the buyer still pays for each line never takes more than the line costs
 * (issue #926). Weights are two-place, non-negative amounts; with no weight at
 * all only a `total` of 0 can be shared.
 */
export function shareByWeight(total: string | number, weights: ReadonlyArray<string | number>): string[] {
  const centsOf = (value: string | number) => {
    const { digits } = round(exact(value), 2);
    if (digits < 0n) throw new Error(`Not a non-negative amount: "${String(value)}"`);
    return digits;
  };
  const cents = centsOf(total);
  const parts = weights.map(centsOf);
  const sum = parts.reduce((a, b) => a + b, 0n);
  if (sum === 0n) {
    if (cents !== 0n) throw new Error(`Nothing to share ${String(total)} over`);
    return parts.map(() => '0.00');
  }
  const shares = parts.map((w, index) => ({ index, cents: (cents * w) / sum, remainder: (cents * w) % sum }));
  const left = Number(cents - shares.reduce((acc, s) => acc + s.cents, 0n));
  [...shares]
    .sort((a, b) => (a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1))
    .slice(0, left)
    .forEach((s) => {
      s.cents += 1n;
    });
  return shares.map((s) => render({ digits: s.cents, scale: 2 }));
}

/**
 * `total` shared over `parts` at `places`: each part rounded half-up, and the
 * cents the rounding gained or lost handed back one at a time — to the parts
 * rounded furthest below their exact value when cents are missing, to those
 * rounded furthest above when there are too many, the earlier part first on a
 * tie. The result adds up to `total` exactly. Used where exact shares are owed:
 * a refund of a rate group split over the lines it came from.
 */
export function allocateHalfUp(
  total: string | number,
  parts: ReadonlyArray<string | number>,
  places = 2,
): string[] {
  const p = checkPlaces(places);
  const exacts = parts.map(exact);
  const scale = Math.max(p, ...exacts.map((e) => e.scale));
  const unit = 10n ** BigInt(scale - p);
  const rounded = exacts.map((e) => round(e, p).digits);
  // The remainder of each part, at the common scale: exact − rounded.
  const remainders = exacts.map((e, i) => rescale(e, scale) - rounded[i]! * unit);
  let missing = round(exact(total), p).digits - rounded.reduce((a, b) => a + b, 0n);
  const order = remainders.map((r, i) => ({ r, i }));
  if (missing > 0n) {
    order.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
    for (let k = 0; missing > 0n && order.length > 0; k = (k + 1) % order.length, missing -= 1n) {
      rounded[order[k]!.i]! += 1n;
    }
  } else if (missing < 0n) {
    order.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r < b.r ? -1 : 1));
    for (let k = 0; missing < 0n && order.length > 0; k = (k + 1) % order.length, missing += 1n) {
      rounded[order[k]!.i]! -= 1n;
    }
  }
  return rounded.map((digits) => render({ digits, scale: p }));
}

/** One rate's row of a VAT summary: the rate as a fraction, and two-place amounts. */
export interface VatRateRow {
  rate: string;
  net: string;
  vat: string;
  gross: string;
}

/** {@link vatByRate}'s answer. */
export interface VatByRate {
  /** One row per rate, ascending. */
  rows: VatRateRow[];
  /**
   * Per input line, in input order: its own gross, `round(net × (1 + rate))`, and that minus its
   * net — informational: the line grosses may differ from the total by a cent.
   */
  lines: Array<{ vat: string; gross: string }>;
  net: string;
  vat: string;
  gross: string;
}

/**
 * **The VAT method — one, everywhere** (owner ruling of 2026-10-24, issue
 * #417; art. 106e ust. 1 pkt 13–14 of the Polish VAT Act): per rate, the VAT
 * is the sum of the nets at that rate times the rate, rounded half-up **once**;
 * the rate's gross is its net plus its VAT; the totals are the sums of the
 * rows. Every document an order produces computes its VAT with this function —
 * the checkout preview, the order, the invoice, a correction, a refund — so
 * they cannot disagree.
 *
 * A line's gross (`lines`) is informational and is **the line's own rounding**,
 * `round(net × (1 + rate))` — what the shop shows (owner ruling of
 * 2026-10-24): 29.50 at 23 % shows 36.29 even beside 16.50 at the same rate,
 * whose rate VAT is 10.58. A document's line grosses may therefore add up to a
 * cent more or less than its total; the VAT and the totals are the rows'.
 * Nets are two-place amounts; a 0 % line (delivery, a discount) is a row of its
 * own with no VAT.
 */
export function vatByRate(
  lines: ReadonlyArray<{ net: string | number; rate: string | number }>,
  unit: 'fraction' | 'percent',
): VatByRate {
  const groups = new Map<string, { rate: Exact; indexes: number[] }>();
  lines.forEach((line, index) => {
    const rate = rateKey(rateFraction(line.rate, unit));
    const key = render(rate);
    const group = groups.get(key) ?? { rate, indexes: [] };
    group.indexes.push(index);
    groups.set(key, group);
  });
  const lineShares: Array<{ vat: string; gross: string }> = lines.map(() => ({ vat: '0.00', gross: '0.00' }));
  const rows = [...groups.entries()]
    .sort((a, b) => compareDecimals(a[0], b[0]))
    .map(([key, group]) => {
      const nets = group.indexes.map((i) => roundHalfUp(lines[i]!.net));
      const net = moneySum(nets);
      const vat = render(round(product(exact(net), group.rate), 2));
      const onePlusRate: Exact = { digits: 10n ** BigInt(group.rate.scale) + group.rate.digits, scale: group.rate.scale };
      group.indexes.forEach((lineIndex, k) => {
        // The line's own rounding — informational (owner ruling of 2026-10-24).
        const gross = render(round(product(exact(nets[k]!), onePlusRate), 2));
        lineShares[lineIndex] = { vat: moneyDifference(gross, nets[k]!), gross };
      });
      return { rate: key, net, vat, gross: moneySum([net, vat]) };
    });
  return {
    rows,
    lines: lineShares,
    net: moneySum(rows.map((r) => r.net)),
    vat: moneySum(rows.map((r) => r.vat)),
    gross: moneySum(rows.map((r) => r.gross)),
  };
}

/**
 * The net behind a gross at one rate, under {@link vatByRate}'s rule: the net
 * `N` with `N + round(N × rate) = gross`, so a gross that rule produced gives
 * back exactly the net it came from (`exact: true`). A gross the rule cannot
 * produce — at 23 %, no net gives 0.03 — answers the nearest net,
 * `round(gross ÷ (1 + rate))`, with the VAT as the remainder (`exact: false`).
 * What a correction credits net when it is handed a gross.
 */
export function netForGrossAtRate(
  gross: string | number,
  rate: string | number,
  unit: 'fraction' | 'percent',
): { net: string; vat: string; exact: boolean } {
  const target = roundHalfUp(gross);
  const nearest = netFromGrossHalfUp(target, rate, unit);
  const factor = rateFraction(rate, unit);
  const centsOf = (value: string) => exact(value).digits;
  for (const delta of [0n, -1n, 1n]) {
    const net = render({ digits: centsOf(nearest) + delta, scale: 2 });
    const vat = render(round(product(exact(net), factor), 2));
    if (compareDecimals(moneySum([net, vat]), target) === 0) return { net, vat, exact: true };
  }
  return { net: nearest, vat: moneyDifference(target, nearest), exact: false };
}

/** One part {@link grossPartsAtRowTarget} placed: its rate, keyed as {@link vatByRate}'s rows key it, its gross and its net. */
export interface GrossPartAtRate {
  rate: string;
  gross: string;
  net: string;
  /** Whether a net carries the row's target gross under the rule; otherwise the nearest one (owner ruling E1). */
  exact: boolean;
}

/**
 * **Places amounts given as a gross at a VAT rate on a document beside its
 * goods** (issue #854: an amount withheld on a return, at the rate of the line
 * it was withheld from; generic, so a negative gross — a discount — goes
 * through it the same way). The row-target rule of {@link chargesByRate}, rule
 * 4, without the split: for each part, in input order, `T_r` is the goods'
 * row gross at its rate (`vatByRate` over the goods nets there) plus the
 * parts already placed at the rate plus this one, and the part's net is
 * `netForGrossAtRate(T_r).net` less the row's net so far. The VAT is then
 * `vatByRate` over the goods and the parts together — no second VAT
 * computation exists — and the row's gross is the goods' row gross plus the
 * parts' gross wherever the rule can produce that gross; where it cannot, the
 * row is a grosz off (`exact: false`). A part's own gross is informational.
 */
export function grossPartsAtRowTarget(input: {
  goods: ReadonlyArray<{ net: string | number; rate: string | number }>;
  parts: ReadonlyArray<{ gross: string | number; rate: string | number }>;
  unit: 'fraction' | 'percent';
}): GrossPartAtRate[] {
  const keyOf = (rate: string | number) => render(rateKey(rateFraction(rate, input.unit)));
  const rows = new Map<string, { net: string; gross: string }>();
  for (const row of vatByRate(input.goods, input.unit).rows) rows.set(row.rate, { net: row.net, gross: row.gross });
  return input.parts.map((part) => {
    const rate = keyOf(part.rate);
    const gross = roundHalfUp(part.gross);
    const row = rows.get(rate) ?? { net: '0.00', gross: '0.00' };
    const target = moneySum([row.gross, gross]);
    const found = netForGrossAtRate(target, rate, 'fraction');
    const net = moneyDifference(found.net, row.net);
    rows.set(rate, { net: found.net, gross: target });
    return { rate, gross, net, exact: found.exact };
  });
}

/** An order-level charge that follows the goods' VAT rates (issue #904). */
export type OrderChargeKind = 'delivery' | 'payment_surcharge';

/** One part of an order-level charge at one VAT rate: {@link chargesByRate}'s answer, two-place amounts. */
export interface ChargeByRate {
  kind: OrderChargeKind;
  /** The rate as a fraction, keyed as {@link vatByRate}'s rows key it (`0.23`, `0`). */
  rate: string;
  /** The part of the charge's gross allocated to this rate. */
  gross: string;
  /** The part's net, by the row-target rule. */
  net: string;
}

/**
 * **Allocates order-level charges — delivery and the payment surcharge — over
 * the goods' VAT rates** (issue #904; owner ruling of 2026-11-07: a charge
 * takes the rate of the goods it accompanies). A charge's price is a **gross**,
 * what the buyer pays (owner ruling E-904-T3 of 2026-11-08); this decides each
 * part's gross and net, and the VAT is then {@link vatByRate} over the goods and
 * the parts together — no second VAT computation exists.
 *
 * The rules, in order:
 * 1. **Weights.** `W_r` is the sum of the goods nets at rate `r` (each net read
 *    at two places) — what the goods are sold for, so the caller passes them
 *    after the discount (issue #926).
 * 2. **Split each charge's gross `G`, in cents.** Each part is
 *    `floor(G × W_r / ΣW)`; the cents left over go one at a time to the largest
 *    remainders, a tie to the higher rate. The parts add up to `G` exactly; a
 *    part of 0.00 is dropped, and so is a charge of 0.00.
 * 3. **If `ΣW = 0`** (every goods line priced at 0.00), the whole charge goes
 *    to the highest rate among the goods lines.
 * 4. **The part's net, by the row target.** `T_r` is the goods' row gross at
 *    `r` plus the parts already placed at `r` plus this part; the part's net is
 *    `netForGrossAtRate(T_r).net` less the row's net so far, never below 0.00.
 *    The goods' row gross is `goodsGross` where the caller passes it: after a
 *    discount the goods' nets may be a grosz off what the buyer was shown
 *    (`goodsGrossAfterDiscount`), and the charge makes it up. So a rate's row
 *    gross is the goods' row gross plus the charges' gross wherever the one VAT
 *    method can produce that gross at all; where it cannot, the row is a grosz
 *    off and so is the total (owner ruling E-904-6 of 2026-11-08), and a
 *    part's own gross is informational, as a line's is.
 *    A part's net may be 0.00; a part is dropped only when its gross is 0.00,
 *    never by its net.
 *
 * Charges are taken in input order, and their parts are answered in that order,
 * each charge's parts by ascending rate. A negative charge, or a non-zero charge
 * with no goods line to follow, is refused.
 */
export function chargesByRate(input: {
  goods: ReadonlyArray<{ net: string | number; rate: string | number }>;
  /** What the goods of a rate come to for the buyer; a rate left out comes to its own row's gross. */
  goodsGross?: ReadonlyArray<{ rate: string | number; gross: string | number }> | undefined;
  charges: ReadonlyArray<{ kind: OrderChargeKind; gross: string | number }>;
  unit: 'fraction' | 'percent';
}): ChargeByRate[] {
  const centsOf = (value: string | number) => round(exact(value), 2).digits;
  const fromCents = (digits: bigint) => render({ digits, scale: 2 });
  // Rule 1: the goods nets per rate, in cents, and each rate's goods row.
  const weights = new Map<string, { rate: Exact; weight: bigint }>();
  for (const line of input.goods) {
    const rate = rateKey(rateFraction(line.rate, input.unit));
    const key = render(rate);
    const net = centsOf(line.net);
    if (net < 0n) throw new Error(`Not a non-negative goods net: "${String(line.net)}"`);
    const entry = weights.get(key) ?? { rate, weight: 0n };
    entry.weight += net;
    weights.set(key, entry);
  }
  // Higher rate first: the order the tie-break reads.
  const rates = [...weights.entries()].sort((a, b) => compareDecimals(b[0], a[0]));
  const total = rates.reduce((acc, [, e]) => acc + e.weight, 0n);
  const goodsRows = new Map(vatByRate(input.goods, input.unit).rows.map((r) => [r.rate, r]));
  const row = new Map(
    rates.map(([key]) => [key, { net: centsOf(goodsRows.get(key)!.net), gross: centsOf(goodsRows.get(key)!.gross) }]),
  );
  for (const shown of input.goodsGross ?? []) {
    const own = row.get(render(rateKey(rateFraction(shown.rate, input.unit))));
    if (own) own.gross = centsOf(shown.gross);
  }

  const answer: ChargeByRate[] = [];
  for (const charge of input.charges) {
    const gross = centsOf(charge.gross);
    if (gross < 0n) throw new Error(`Not a non-negative charge: "${String(charge.gross)}"`);
    if (gross === 0n) continue;
    if (rates.length === 0) throw new Error(`No goods line for the ${charge.kind} charge to follow`);
    // Rule 2 (and rule 3 when no goods line carries a value).
    let parts: Array<{ key: string; cents: bigint }>;
    if (total === 0n) {
      parts = [{ key: rates[0]![0], cents: gross }];
    } else {
      const shares = rates.map(([key, e], index) => ({
        key,
        index,
        cents: (gross * e.weight) / total,
        remainder: (gross * e.weight) % total,
      }));
      let left = gross - shares.reduce((acc, s) => acc + s.cents, 0n);
      const byRemainder = [...shares].sort((a, b) =>
        a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
      );
      for (const share of byRemainder) {
        if (left === 0n) break;
        share.cents += 1n;
        left -= 1n;
      }
      parts = shares;
    }
    // Rule 4, by ascending rate in the answer.
    for (const part of [...parts].reverse()) {
      if (part.cents === 0n) continue;
      const current = row.get(part.key)!;
      const target = current.gross + part.cents;
      const found = centsOf(netForGrossAtRate(fromCents(target), part.key, 'fraction').net);
      const rowNet = found > current.net ? found : current.net;
      answer.push({ kind: charge.kind, rate: part.key, gross: fromCents(part.cents), net: fromCents(rowNet - current.net) });
      row.set(part.key, { net: rowNet, gross: target });
    }
  }
  return answer;
}

/** A line as {@link lineGrossesPerRate} and {@link discountNetsByLine} read it. */
export interface NetAtRate {
  net: string | number;
  rate: string | number;
}

/**
 * What the buyer pays for each line, adding up per rate to the gross the one
 * VAT method gives the rate (`vatByRate`): each line's exact gross rounded, and
 * the cents that gains or loses handed back within the rate
 * ({@link allocateHalfUp}). It is what a discount is spread by and capped at
 * (issue #926), so 100 % off takes exactly what the goods cost. Not a line's
 * stored gross, which is its own rounding.
 */
export function lineGrossesPerRate(lines: readonly NetAtRate[], unit: 'fraction' | 'percent'): string[] {
  const grosses = lines.map(() => '0.00');
  for (const own of linesByRate(lines, unit)) {
    const factor = decimalSum(1, own.rate);
    const shares = allocateHalfUp(
      vatByRate(own.lines, 'fraction').gross,
      own.lines.map((l) => decimalProduct(l.net, factor)),
    );
    own.lines.forEach((l, i) => {
      grosses[l.index] = shares[i]!;
    });
  }
  return grosses;
}

/**
 * A line's exact gross, `net × (1 + rate)`, cut to the grosz below and the one
 * above (the same twice where it needs no rounding). A discount never exceeds
 * `most`; one of at least `least` leaves less than a grosz of the line, so the
 * line is free ({@link discountNetsByLine}).
 */
export function lineGrossBounds(line: NetAtRate, unit: 'fraction' | 'percent'): { least: string; most: string } {
  const net = round(exact(line.net), 2);
  const gross = product(net, exact(decimalSum(1, render(rateFraction(line.rate, unit)))));
  const grosz = 10n ** BigInt(gross.scale - 2);
  const least = gross.digits / grosz;
  const most = gross.digits % grosz === 0n ? least : least + 1n;
  return { least: render({ digits: least, scale: 2 }), most: render({ digits: most, scale: 2 }) };
}

/**
 * A discount's gross on each line (issue #926): the promotion engine's own
 * answer (`PromotionApplication.lineDiscounts`) where it adds up to the discount
 * and neither a line nor a rate loses more than it costs; else — an engine that does not say —
 * the discount spread by what the buyer pays for each line. Never more than the
 * goods cost. The basket and the order both read it, so they agree.
 */
export function discountPerLine(input: {
  lines: readonly NetAtRate[];
  discount: string | number;
  answered?: ReadonlyArray<string | number> | undefined;
  unit: 'fraction' | 'percent';
}): string[] {
  const grosses = lineGrossesPerRate(input.lines, input.unit);
  const all = moneySum(['0', ...grosses]);
  const asked = roundHalfUp(input.discount);
  const discount = compareDecimals(asked, all) > 0 ? all : asked;
  const answered = input.answered?.map((d) => roundHalfUp(d));
  const usable =
    answered !== undefined &&
    answered.length === grosses.length &&
    // A line may go a few groszy past its own gross: the rounding of its rate has to stand somewhere.
    answered.every(
      (d, i) =>
        compareDecimals(d, 0) >= 0 &&
        compareDecimals(d, decimalSum(lineGrossBounds(input.lines[i]!, input.unit).most, decimalProduct('0.01', input.lines.length))) <= 0,
    ) &&
    linesByRate(input.lines, input.unit).every(
      (own) => compareDecimals(moneySum(own.lines.map((l) => answered[l.index]!)), vatByRate(own.lines, 'fraction').gross) <= 0,
    ) &&
    compareDecimals(moneySum(['0', ...answered]), discount) === 0;
  return usable ? answered : shareByWeight(discount, grosses);
}

/** A line with its gross discount, as {@link discountPerLine} answers it. */
export interface DiscountedNetAtRate extends NetAtRate {
  discount: string | number;
}

/**
 * Which lines a discount makes free: less than a grosz of the line's exact
 * gross is left ({@link lineGrossBounds}). One definition for the promotions,
 * where a free line takes no further discount, and for the nets, where it ends
 * at 0.00.
 *
 * Where every line of a rate would be free by it, though the discounts leave
 * two groszy or more of the rate's gross, that has to stand on a line: the one
 * with most left is not free. A single grosz is the rounding of the rate.
 */
export function freeLines(lines: readonly DiscountedNetAtRate[], unit: 'fraction' | 'percent'): boolean[] {
  const free = lines.map(() => false);
  for (const own of linesByRate(lines, unit)) {
    const priced = own.lines.filter((l) => compareDecimals(l.net, 0) > 0);
    const rows = priced.map((l) => {
      const discount = roundHalfUp(lines[l.index]!.discount);
      const left = decimalSum(decimalProduct(l.net, decimalSum(1, own.rate)), `-${discount}`);
      return { index: l.index, discount, left, isFree: compareDecimals(discount, 0) > 0 && compareDecimals(discount, lineGrossBounds(l, 'fraction').least) >= 0 };
    });
    for (const r of rows) free[r.index] = r.isFree;
    if (rows.length === 0 || rows.some((r) => !r.isFree)) continue;
    const left = moneyDifference(vatByRate(own.lines, 'fraction').gross, moneySum(rows.map((r) => r.discount)));
    if (compareDecimals(left, '0.02') < 0) continue;
    const keeper = rows.reduce((a, b) => (compareDecimals(b.left, a.left) > 0 ? b : a));
    free[keeper.index] = false;
  }
  return free;
}

/**
 * The net each line's gross discount takes off it (issue #926, ruling D1: a
 * discount is a gross amount, the VAT is taken out of it). Per rate, the goods'
 * net after the discount is the one whose gross is the row's gross less the
 * discounts there (`netForGrossAtRate`), so no second VAT computation exists.
 *
 * 1. A line without a discount keeps its whole net, unless the discounts leave
 *    nothing of the rate's gross: then nothing is left of any line's net.
 * 2. A free line ({@link freeLines}) loses its whole net.
 * 3. What is left of the difference is shared over the other discounted lines by
 *    their discounts, no line losing more than its net.
 *
 * Where no net gives the row's gross, or no line of kind 3 is there to take the
 * difference, the row is a grosz off, and so is the products' gross.
 */
export function discountNetsByLine(lines: readonly DiscountedNetAtRate[], unit: 'fraction' | 'percent'): string[] {
  const nets = lines.map(() => '0.00');
  const isFree = freeLines(lines, unit);
  for (const own of linesByRate(lines, unit)) {
    const rows = own.lines.map((l) => ({ ...l, discount: roundHalfUp(lines[l.index]!.discount) }));
    const discounted = rows.filter((r) => compareDecimals(r.discount, 0) > 0);
    if (discounted.length === 0) continue;
    const row = vatByRate(own.lines, 'fraction');
    const target = moneyDifference(row.gross, moneySum(discounted.map((r) => r.discount)));
    if (compareDecimals(target, 0) <= 0) {
      for (const r of rows) nets[r.index] = r.net;
      continue;
    }
    const kept = netForGrossAtRate(target, own.rate, 'fraction').net;

    const free = discounted.filter((r) => isFree[r.index]);
    const partial = discounted.filter((r) => !isFree[r.index]);
    for (const r of free) nets[r.index] = r.net;
    const rest = moneyDifference(row.net, moneySum([kept, ...free.map((r) => r.net)]));
    for (const { index, share } of shareWithin(rest, partial)) nets[index] = share;
  }
  return nets;
}

/**
 * What the goods of each rate come to after the discount, as the buyer was
 * shown it: the rate's gross less the discounts there. The charges start from
 * it ({@link chargesByRate}), so a grosz the goods' own net cannot reach is not
 * added to one the charge's cannot. A rate whose goods are all free comes to
 * 0.00: a grosz the discounts leave there is on no line, and no charge pays it.
 */
export function goodsGrossAfterDiscount(
  lines: readonly DiscountedNetAtRate[],
  unit: 'fraction' | 'percent',
): Array<{ rate: string; gross: string }> {
  const nets = discountNetsByLine(lines, unit);
  return linesByRate(lines, unit).map((own) => {
    if (own.lines.every((l) => compareDecimals(l.net, nets[l.index]!) === 0)) return { rate: own.rate, gross: '0.00' };
    const discount = moneySum(own.lines.map((l) => roundHalfUp(lines[l.index]!.discount)));
    const gross = moneyDifference(vatByRate(own.lines, 'fraction').gross, discount);
    return { rate: own.rate, gross: compareDecimals(gross, 0) > 0 ? gross : '0.00' };
  });
}

/** `total` over the rows by their discounts, each at most its net; what a row cannot hold goes where there is room, or nowhere. */
function shareWithin(
  total: string,
  rows: ReadonlyArray<{ index: number; net: string; discount: string }>,
): Array<{ index: number; share: string }> {
  const room = moneySum(['0', ...rows.map((r) => r.net)]);
  if (compareDecimals(total, 0) <= 0) return rows.map(({ index }) => ({ index, share: '0.00' }));
  if (compareDecimals(total, room) >= 0) return rows.map(({ index, net }) => ({ index, share: net }));
  const shares = shareByWeight(total, rows.map((r) => r.discount)).map((share, i) =>
    compareDecimals(share, rows[i]!.net) > 0 ? rows[i]!.net : share,
  );
  const rest = moneyDifference(total, moneySum(shares));
  const extra = shareByWeight(rest, rows.map((r, i) => moneyDifference(r.net, shares[i]!)));
  return rows.map(({ index }, i) => ({ index, share: moneySum([shares[i]!, extra[i]!]) }));
}

/** The lines grouped by rate, each net at two places, with the index it came from. */
function linesByRate(
  lines: readonly NetAtRate[],
  unit: 'fraction' | 'percent',
): Array<{ rate: string; lines: Array<{ net: string; rate: string; index: number }> }> {
  const groups = new Map<string, Array<{ net: string; rate: string; index: number }>>();
  lines.forEach((line, index) => {
    const rate = render(rateKey(rateFraction(line.rate, unit)));
    const own = groups.get(rate) ?? [];
    own.push({ net: roundHalfUp(line.net), rate, index });
    groups.set(rate, own);
  });
  return [...groups].map(([rate, own]) => ({ rate, lines: own }));
}
