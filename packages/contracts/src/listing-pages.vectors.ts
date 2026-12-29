// Shared vectors for numbered listing pages (`specs/221-numbered-pagination/`
// `contracts/listing-pages.md` §1 – §2, SC-004, SC-005).
//
// This package's tests run them through `listing-pages.ts`; a storefront that
// numbers its listings — the reference one or a custom one — runs the same rows
// through its own routes, so the rules a crawler sees cannot drift from the
// helpers.
//
// Data only. It is compiled into `dist` on purpose, so a consumer's test
// imports it as `@endora-commerce/contracts/listing-pages.vectors`, and it must
// therefore import nothing a consumer's install lacks (no `vitest`).

/**
 * One reading of `?page=`: `readListingPageParam(new URLSearchParams(query), { numbered })` must
 * answer `expected`. A redirect's `query` is the target's query string as `URLSearchParams`
 * serialises it (brackets percent-encoded); `status` is the redirect's HTTP status.
 */
export interface ListingPageParamVector {
  readonly name: string;
  readonly query: string;
  readonly numbered: boolean;
  readonly expected:
    | { readonly kind: 'absent' }
    | { readonly kind: 'page'; readonly page: number }
    | { readonly kind: 'redirect'; readonly query: string; readonly status: 307 | 308 }
    | { readonly kind: 'not-found' };
}

export const LISTING_PAGE_PARAM_VECTORS: readonly ListingPageParamVector[] = [
  // No `page`: page 1, today's cursor rules.
  { name: 'no query', query: '', numbered: true, expected: { kind: 'absent' } },
  { name: 'no page, other parameters', query: 'view=list&limit=48', numbered: true, expected: { kind: 'absent' } },
  { name: 'a cursor without page is served as today', query: 'cursor=abc', numbered: true, expected: { kind: 'absent' } },
  { name: 'no page on a listing that is not numbered', query: 'sort=price', numbered: false, expected: { kind: 'absent' } },

  // `page=` or `page=1` (`page=0…01`) → without `page`, 308.
  { name: 'page=1', query: 'page=1', numbered: true, expected: { kind: 'redirect', query: '', status: 308 } },
  { name: 'page= (empty)', query: 'page=', numbered: true, expected: { kind: 'redirect', query: '', status: 308 } },
  { name: 'page=01', query: 'page=01', numbered: true, expected: { kind: 'redirect', query: '', status: 308 } },
  { name: 'page=0001', query: 'page=0001', numbered: true, expected: { kind: 'redirect', query: '', status: 308 } },
  { name: 'page=1 keeps every other parameter', query: 'view=list&page=1&limit=48', numbered: true, expected: { kind: 'redirect', query: 'view=list&limit=48', status: 308 } },

  // `page=0…0N`, N ≥ 2 → `page=N`, 308.
  { name: 'page=02', query: 'page=02', numbered: true, expected: { kind: 'redirect', query: 'page=2', status: 308 } },
  { name: 'page=007 keeps its place among the parameters', query: 'view=list&page=007&limit=48', numbered: true, expected: { kind: 'redirect', query: 'view=list&page=7&limit=48', status: 308 } },
  { name: 'page=025000', query: 'page=025000', numbered: true, expected: { kind: 'redirect', query: 'page=25000', status: 308 } },

  // `page=N`, 2 ≤ N ≤ 25 000, digits only, numbered listing → render page N.
  { name: 'page=2', query: 'page=2', numbered: true, expected: { kind: 'page', page: 2 } },
  { name: 'page=125 with a view and a page size', query: 'page=125&view=list&limit=48', numbered: true, expected: { kind: 'page', page: 125 } },
  { name: 'page=25000', query: 'page=25000', numbered: true, expected: { kind: 'page', page: 25000 } },
  { name: 'page=4 under sort=-createdAt (the caller decides numbered)', query: 'sort=-createdAt&page=4', numbered: true, expected: { kind: 'page', page: 4 } },

  // `page` and `cursor` → without `cursor`, 308.
  { name: 'page=3 and a cursor', query: 'page=3&cursor=abc', numbered: true, expected: { kind: 'redirect', query: 'page=3', status: 308 } },
  { name: 'a cursor and page=3, other parameters kept', query: 'cursor=abc&view=list&page=3', numbered: true, expected: { kind: 'redirect', query: 'view=list&page=3', status: 308 } },

  // `page` on a listing that is not numbered → without `page`, 307.
  { name: 'sort=price&page=3', query: 'sort=price&page=3', numbered: false, expected: { kind: 'redirect', query: 'sort=price', status: 307 } },
  { name: 'sort=name&page=3', query: 'sort=name&page=3', numbered: false, expected: { kind: 'redirect', query: 'sort=name', status: 307 } },
  { name: 'an attribute filter and page=3', query: 'filter%5Battr.colour%5D=red&page=3', numbered: false, expected: { kind: 'redirect', query: 'filter%5Battr.colour%5D=red', status: 307 } },
  { name: 'a text query and page=3', query: 'q=drill&page=3', numbered: false, expected: { kind: 'redirect', query: 'q=drill', status: 307 } },

  // `page` repeated, signed, fractional, `0`, letters, > 25 000 → not found.
  { name: 'page repeated', query: 'page=2&page=3', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page repeated with one value', query: 'page=2&page=2', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page repeated, one empty', query: 'page=&page=2', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=-1', query: 'page=-1', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=+2', query: 'page=%2B2', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=1.5', query: 'page=1.5', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=2.0', query: 'page=2.0', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=0', query: 'page=0', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=000', query: 'page=000', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=abc', query: 'page=abc', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=2abc', query: 'page=2abc', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=1e3', query: 'page=1e3', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page with a space', query: 'page=%202', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=25001', query: 'page=25001', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page=0025001', query: 'page=0025001', numbered: true, expected: { kind: 'not-found' } },
  { name: 'page far beyond any number', query: 'page=99999999999999999999', numbered: true, expected: { kind: 'not-found' } },

  // Combined rows: one redirect, 307 when any part is temporary, else 308.
  { name: 'page=02 and a cursor', query: 'page=02&cursor=abc', numbered: true, expected: { kind: 'redirect', query: 'page=2', status: 308 } },
  { name: 'page=1 and a cursor', query: 'cursor=abc&page=1', numbered: true, expected: { kind: 'redirect', query: '', status: 308 } },
  { name: 'page= and a cursor', query: 'page=&cursor=abc', numbered: true, expected: { kind: 'redirect', query: '', status: 308 } },
  { name: 'page=03 on a listing that is not numbered', query: 'sort=price&page=03', numbered: false, expected: { kind: 'redirect', query: 'sort=price', status: 307 } },
  { name: 'page=3 and a cursor on a listing that is not numbered', query: 'sort=name&page=3&cursor=abc', numbered: false, expected: { kind: 'redirect', query: 'sort=name', status: 307 } },
  // The spelling rows hold whatever is ruled about scope (OQ-13): page 1 is always the bare address.
  { name: 'page=1 on a listing that is not numbered', query: 'sort=price&page=1', numbered: false, expected: { kind: 'redirect', query: 'sort=price', status: 308 } },
  { name: 'page= on a listing that is not numbered', query: 'q=drill&page=', numbered: false, expected: { kind: 'redirect', query: 'q=drill', status: 308 } },
  { name: 'page=01 and a cursor on a listing that is not numbered', query: 'sort=price&cursor=abc&page=01', numbered: false, expected: { kind: 'redirect', query: 'sort=price', status: 308 } },
  // A malformed page is not found on every listing, numbered or not.
  { name: 'page=0 on a listing that is not numbered', query: 'sort=price&page=0', numbered: false, expected: { kind: 'not-found' } },
  { name: 'page repeated on a listing that is not numbered', query: 'sort=price&page=2&page=3', numbered: false, expected: { kind: 'not-found' } },
  { name: 'page=abc beside a cursor', query: 'cursor=abc&page=abc', numbered: true, expected: { kind: 'not-found' } },
];

/** `isDefaultListingOrder(sort)` must answer `expected` (§1: absent, `relevance`, `-createdAt`; an unrecognised value parses to absent). */
export const DEFAULT_LISTING_ORDER_VECTORS: readonly { readonly sort: string | undefined; readonly expected: boolean }[] = [
  { sort: undefined, expected: true },
  { sort: 'relevance', expected: true },
  { sort: '-createdAt', expected: true },
  { sort: 'name', expected: false },
  { sort: '-name', expected: false },
  { sort: 'price', expected: false },
  { sort: '-price', expected: false },
  { sort: '-rating', expected: false },
  { sort: '', expected: true },
  { sort: 'createdAt', expected: true },
  { sort: 'bogus', expected: true },
];

/** `isNumberedListing(state)` must answer `expected` (FR-001, FR-012). */
export const NUMBERED_LISTING_VECTORS: readonly {
  readonly name: string;
  readonly state: { readonly sort: string | undefined; readonly priceBound: boolean; readonly attributeFilterCount: number; readonly q: boolean };
  readonly expected: boolean;
}[] = [
  { name: 'the plain listing', state: { sort: undefined, priceBound: false, attributeFilterCount: 0, q: false }, expected: true },
  { name: 'sort=relevance', state: { sort: 'relevance', priceBound: false, attributeFilterCount: 0, q: false }, expected: true },
  { name: 'sort=-createdAt', state: { sort: '-createdAt', priceBound: false, attributeFilterCount: 0, q: false }, expected: true },
  { name: 'sort=name', state: { sort: 'name', priceBound: false, attributeFilterCount: 0, q: false }, expected: false },
  { name: 'sort=-name', state: { sort: '-name', priceBound: false, attributeFilterCount: 0, q: false }, expected: false },
  { name: 'sort=price', state: { sort: 'price', priceBound: false, attributeFilterCount: 0, q: false }, expected: false },
  { name: 'sort=-price', state: { sort: '-price', priceBound: false, attributeFilterCount: 0, q: false }, expected: false },
  { name: 'a price bound', state: { sort: undefined, priceBound: true, attributeFilterCount: 0, q: false }, expected: false },
  { name: 'one attribute filter', state: { sort: undefined, priceBound: false, attributeFilterCount: 1, q: false }, expected: false },
  { name: 'two attribute filters', state: { sort: undefined, priceBound: false, attributeFilterCount: 2, q: false }, expected: false },
  { name: 'a text query', state: { sort: undefined, priceBound: false, attributeFilterCount: 0, q: true }, expected: false },
  { name: 'a text query under relevance', state: { sort: 'relevance', priceBound: false, attributeFilterCount: 0, q: true }, expected: false },
];

/** `isCanonicalListingState(state)` must answer `expected` (FR-011, FR-020, FR-021). */
export const CANONICAL_LISTING_STATE_VECTORS: readonly {
  readonly state: { readonly numbered: boolean; readonly limit: number | undefined };
  readonly expected: boolean;
}[] = [
  { state: { numbered: true, limit: undefined }, expected: true },
  { state: { numbered: true, limit: 24 }, expected: true },
  { state: { numbered: true, limit: 48 }, expected: false },
  { state: { numbered: true, limit: 96 }, expected: false },
  { state: { numbered: false, limit: undefined }, expected: false },
  { state: { numbered: false, limit: 24 }, expected: false },
];

/**
 * `listingPageLinks(current, total)` must answer `expected` (spec.md US2, FR-030). A `current`
 * beyond `total` — a count read before the listing grew — reads `total` as `current`, so the
 * current page is the last one.
 */
export const LISTING_PAGE_LINK_VECTORS: readonly {
  readonly current: number;
  readonly total: number;
  readonly expected: readonly number[];
}[] = [
  { current: 1, total: 7011, expected: [2, 3, 11, 101, 1001, 7011] },
  { current: 500, total: 7011, expected: [1, 400, 490, 498, 499, 501, 502, 510, 600, 1500, 7011] },
  { current: 7011, total: 7011, expected: [1, 6011, 6911, 7001, 7009, 7010] },
  { current: 1, total: 1, expected: [] },
  { current: 1, total: 0, expected: [] },
  { current: 1, total: 2, expected: [2] },
  { current: 2, total: 2, expected: [1] },
  { current: 3, total: 5, expected: [1, 2, 4, 5] },
  { current: 1, total: 125, expected: [2, 3, 11, 101, 125] },
  { current: 12345, total: 25000, expected: [1, 2345, 11345, 12245, 12335, 12343, 12344, 12346, 12347, 12355, 12445, 13345, 22345, 25000] },
  // A stale count: the current page is beyond the total, and is read as the last page.
  { current: 7, total: 5, expected: [1, 5, 6] },
  { current: 2, total: 1, expected: [1] },
  { current: 3, total: 0, expected: [1, 2] },
  { current: 30, total: 12, expected: [1, 20, 28, 29] },
];
