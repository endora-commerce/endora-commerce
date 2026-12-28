import { decimalProduct, decimalSum, decimalText, productTypeSchema, type ListingPriceGrossOrder } from '@endora-commerce/contracts';

/**
 * An order by the gross price (issue #3438). One rate keeps the net order, so a product type's rows
 * read in net order are in gross order too: each type is read by itself, at its own rate, and the
 * streams are merged. The order is by the exact `net × (1 + rate)`, before any rounding.
 */
export interface TypeRate {
  type: string;
  /** A fraction, as a decimal string. */
  rate: string;
}

/** The rate of every product type; one the caller names no rate for is charged none. */
export function typeRates(rates: ListingPriceGrossOrder['rates']): TypeRate[] {
  return productTypeSchema.options.map((type) => ({ type, rate: decimalText(rates[type] ?? 0) }));
}

/** `net × (1 + rate)`, unrounded. */
export function exactGross(net: string, rate: string): string {
  return decimalProduct(net, decimalSum('1', rate));
}

/**
 * Where a walk that stands at the exact gross `gross` stands among the net prices of one rate:
 * `net` is that position rounded down to the four places a net price has, and `exact` says whether
 * nothing was cut off. Only a net price that meets the position exactly is decided by product id.
 */
export function netPositionOf(gross: string, rate: string): { net: string; exact: boolean } {
  const g = digitsOf(gross);
  const f = digitsOf(decimalSum('1', rate));
  const numerator = g.digits * 10n ** BigInt(f.scale + NET_PLACES);
  const denominator = f.digits * 10n ** BigInt(g.scale);
  const units = (numerator / denominator).toString().padStart(NET_PLACES + 1, '0');
  return {
    net: `${units.slice(0, -NET_PLACES)}.${units.slice(-NET_PLACES)}`,
    exact: numerator % denominator === 0n,
  };
}

const NET_PLACES = 4;

function digitsOf(value: string): { digits: bigint; scale: number } {
  const [whole = '', fraction = ''] = value.split('.');
  return { digits: BigInt(whole + fraction), scale: fraction.length };
}
