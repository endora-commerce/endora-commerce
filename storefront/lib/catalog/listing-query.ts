import type { ProductListSort } from '@endora-commerce/contracts';
import { parsePriceBound, parseSortParam } from '../catalog-price-query';

/**
 * How the category page and the filter landing page read a request's listing state, apart from the
 * pages so both read it alike (`specs/218-filter-landing-pages/` T043).
 */

/** The request's `filter[attr.<key>]` values, decoded once by the router and never folded. */
export function collectAttributeFilters(
  raw: Record<string, string | string[] | undefined>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const m = /^filter\[attr\.([^\]]+)\]$/.exec(key);
    if (m && m[1]) {
      out[m[1]] = Array.isArray(value) ? value.map(String) : [String(value)];
    }
  }
  return out;
}

/** What a listing's controls carry between its states: the order, the page size, the cursor, the view and the price bounds. */
export interface ListingChrome {
  sort?: ProductListSort;
  limit?: 24 | 48 | 96;
  cursor?: string;
  view: 'grid' | 'list';
  /** The query every link of the listing starts from. */
  baseQuery: Record<string, string>;
}

export function parseChromeQuery(raw: Record<string, string | string[] | undefined>): ListingChrome {
  const baseQuery: Record<string, string> = {};
  const sort = parseSortParam(raw['sort']);
  let limit: 24 | 48 | 96 | undefined;
  let cursor: string | undefined;
  let view: 'grid' | 'list' = 'grid';
  if (sort !== undefined) baseQuery['sort'] = sort;
  for (const key of ['minPrice', 'maxPrice'] as const) {
    const bound = parsePriceBound(raw[key]);
    if (bound !== undefined) baseQuery[key] = String(bound);
  }
  if (typeof raw['limit'] === 'string') {
    const n = Number(raw['limit']);
    if (n === 24 || n === 48 || n === 96) {
      limit = n;
      baseQuery['limit'] = String(n);
    }
  }
  if (typeof raw['view'] === 'string' && raw['view'] === 'list') {
    view = 'list';
    baseQuery['view'] = 'list';
  }
  if (typeof raw['cursor'] === 'string') {
    cursor = raw['cursor'];
    baseQuery['cursor'] = cursor;
  }
  return {
    ...(sort !== undefined ? { sort } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    view,
    baseQuery,
  };
}
