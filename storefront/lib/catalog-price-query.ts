import { productListSortSchema, type ProductListCapabilities, type ProductListSort } from '@endora-commerce/contracts';

/**
 * The listing chrome's two feature-086 query parameters, parsed once for both
 * catalogue pages (feature 086 / FR-023).
 *
 * Extracted rather than written twice because the two pages already had two
 * copies of the sort parser and they had already drifted in shape; a third
 * pair, over a control whose whole point is that it agrees with the API, is a
 * drift waiting to be a wrong ordering on one route and not the other.
 *
 * A malformed or negative bound is **dropped**, matching what the API's own
 * hand-parsed surface does with every other malformed parameter. A minimum
 * above a maximum is read the other way round, in the query and in the fields:
 * the API refuses such a range (`PRICE_RANGE_INVALID`, FR-008), and the refusal
 * was the error page.
 */
export interface CatalogPriceQuery {
  sort?: ProductListSort | undefined;
  minPrice?: number | undefined;
  maxPrice?: number | undefined;
}

export function parseSortParam(raw: unknown): ProductListSort | undefined {
  const parsed = productListSortSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export function parsePriceBound(raw: unknown): number | undefined {
  if (typeof raw !== 'string' || raw.trim() === '') return undefined;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : undefined;
}

/** The two bounds of a query, the lower one first. */
export function parsePriceBounds(
  raw: Record<string, string | string[] | undefined>,
): Pick<CatalogPriceQuery, 'minPrice' | 'maxPrice'> {
  const minPrice = parsePriceBound(raw['minPrice']);
  const maxPrice = parsePriceBound(raw['maxPrice']);
  if (minPrice !== undefined && maxPrice !== undefined && minPrice > maxPrice) return { minPrice: maxPrice, maxPrice: minPrice };
  return {
    ...(minPrice !== undefined ? { minPrice } : {}),
    ...(maxPrice !== undefined ? { maxPrice } : {}),
  };
}

export function parseCatalogPriceQuery(
  raw: Record<string, string | string[] | undefined>,
): CatalogPriceQuery {
  const sort = parseSortParam(raw['sort']);
  return { ...(sort !== undefined ? { sort } : {}), ...parsePriceBounds(raw) };
}

/** Is a price control in use on this request? Decides FR-024's note. */
export function priceControlsActive(query: CatalogPriceQuery): boolean {
  return (
    query.sort === 'price' ||
    query.sort === '-price' ||
    query.minPrice !== undefined ||
    query.maxPrice !== undefined
  );
}

/**
 * Issue #3340 — the prices the two fields compare, where the page has to say it: gross as the server
 * answered it, else net beside cards that show a gross price. A page of net prices only says nothing,
 * as its cards do. An older backend names no basis and compares net prices.
 */
export function priceFieldBasis(capabilities: ProductListCapabilities | undefined): 'net' | 'gross' | undefined {
  if (capabilities?.priceRangeBasis === 'gross') return 'gross';
  return capabilities?.priceDisplayMode === 'gross_only' || capabilities?.priceDisplayMode === 'both' ? 'net' : undefined;
}
