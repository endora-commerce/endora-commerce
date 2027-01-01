import {
  compareDecimal,
  decimalProduct,
  decimalSum,
  decimalText,
  formatUnits,
  grossUnitPriceHalfUp,
  netRangeOfGrossUnitRange,
  productTypeSchema,
  type DisplayMode,
  type ListingPriceGrossOrder,
  type PriceRangeBasisRequest,
  type ProductType,
} from '@endora-commerce/contracts';
import type { BuyerVatRates } from './product-vat-rates.js';

/**
 * A price range's bounds as four-place decimal strings — the one conversion
 * every price path reads them through (review 3 of release 0.108.0, B3).
 *
 * An amount has four places, so the exact bound is the minimum rounded **up**
 * and the maximum rounded **down** to four places: `minPrice=9.04504` keeps
 * 9.0451 and not 9.0450, which is what comparing with the number as typed
 * answers. `toFixed(4)` rounded the double instead, and the range walk under
 * any other sort compared `Number(amount)` with the bound as typed, so the same
 * filter selected different products under different sorts.
 */
export interface AmountRange {
  min?: string;
  max?: string;
}

/** The price range of a listing request. */
export interface ListingPriceRange {
  /** Net bounds that hold every match, and for a gross range a few products more: {@link passes} decides. */
  net: AmountRange;
  /** The bounds as asked, which a gross range compares with the prices the cards show. */
  asked: AmountRange;
  /** The range per rate; the types are named where more than one rate applies. */
  parts: ReadonlyArray<{ types: readonly ProductType[] | null; amountRange: AmountRange & { grossAtRate?: number } }>;
  /** Whether a product of `type` at this net price lies in the range, compared as decimals. */
  passes(net: string, type: ProductType): boolean;
}

export interface PriceBounds {
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
}

/**
 * Issue #3340 — the rates the bounds are read at, or `null` where they compare
 * net prices. Gross needs all three: the caller asked for the displayed prices,
 * the page shows gross ones only, and the rates are known. Without a rate the
 * cards show net, and so do the bounds.
 */
export async function grossRangeRates(
  basis: PriceRangeBasisRequest | undefined,
  mode: DisplayMode | undefined,
  vatRates: BuyerVatRates | undefined,
): Promise<ReadonlyMap<ProductType, number> | null> {
  if (basis !== 'displayed' || mode !== 'gross_only' || vatRates === undefined) return null;
  return vatRates(productTypeSchema.options);
}

/** Issue #3438 — the exact gross a price sort compares. A type without a rate is charged none. */
export type GrossOf = (net: string, type: ProductType) => string;

/**
 * Issue #3438 — what a price sort orders by, with `rates` as {@link grossRangeRates} answers them:
 * the gross where the page shows gross prices at more than one rate, and `null` for the net price
 * everywhere else. One rate for every type keeps the net order, which reads less.
 */
export function grossPriceOrder(
  rates: ReadonlyMap<ProductType, number> | null,
  range: ListingPriceRange | undefined,
): { order: ListingPriceGrossOrder; grossOf: GrossOf } | null {
  if (rates === null) return null;
  const rateOf = (type: ProductType): number => rates.get(type) ?? 0;
  if (new Set(productTypeSchema.options.map(rateOf)).size === 1) return null;
  return {
    order: { rates: Object.fromEntries(rates), ...(range ? { range: range.asked } : {}) },
    grossOf: (net, type) => decimalProduct(net, decimalSum('1', rateOf(type))),
  };
}

/** `rates` as {@link grossRangeRates} answers them; `undefined` without a bound. */
export function listingPriceRange(
  { minPrice, maxPrice }: PriceBounds,
  rates: ReadonlyMap<ProductType, number> | null,
): ListingPriceRange | undefined {
  if (minPrice === undefined && maxPrice === undefined) return undefined;
  const asked: AmountRange = {
    ...(minPrice !== undefined ? { min: amountBound(minPrice, 'min') } : {}),
    ...(maxPrice !== undefined ? { max: amountBound(maxPrice, 'max') } : {}),
  };
  if (rates === null) {
    return { asked, net: asked, parts: [{ types: null, amountRange: asked }], passes: (net) => within(net, asked) };
  }
  // A type without a rate is charged none, as its card reads it (`vatRateFieldFor`).
  const rateOf = (type: ProductType): number => rates.get(type) ?? 0;
  const byRate = new Map<number, ProductType[]>();
  for (const type of productTypeSchema.options) byRate.set(rateOf(type), [...(byRate.get(rateOf(type)) ?? []), type]);
  // A higher rate means a lower net for the same gross.
  const netAt = (rate: number): AmountRange => netRangeOfGrossUnitRange(asked, rate);
  const { min } = netAt(Math.max(...byRate.keys()));
  const { max } = netAt(Math.min(...byRate.keys()));
  return {
    asked,
    net: { ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) },
    parts: [...byRate].map(([grossAtRate, types]) => ({
      types: byRate.size === 1 ? null : types,
      amountRange: { ...asked, grossAtRate },
    })),
    passes: (net, type) => {
      const rate = rateOf(type);
      try {
        return within(grossUnitPriceHalfUp(net, rate, 'fraction'), asked);
      } catch {
        return false;
      }
    },
  };
}

function amountBound(value: number, side: 'min' | 'max'): string {
  const [whole = '0', fraction = ''] = decimalText(value).split('.');
  let units = BigInt(whole) * 10_000n + BigInt(fraction.slice(0, 4).padEnd(4, '0'));
  if (side === 'min' && /[1-9]/.test(fraction.slice(4))) units += 1n;
  return formatUnits(units);
}

/** An amount that does not parse lies in no range. */
function within(amount: string, range: AmountRange): boolean {
  try {
    if (range.min !== undefined && compareDecimal(amount, range.min) < 0) return false;
    if (range.max !== undefined && compareDecimal(amount, range.max) > 0) return false;
    return true;
  } catch {
    return false;
  }
}
