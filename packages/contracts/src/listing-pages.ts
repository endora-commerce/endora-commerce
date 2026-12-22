// `specs/221-numbered-pagination/` `contracts/listing-pages.md` — numbered listing pages on a
// storefront: which listings are numbered, how `?page=` is read and normalised, which states are
// canonical, and which page numbers the pagination control links. Pure, so the reference storefront
// and a custom one apply the same rules; the vectors are `listing-pages.vectors.ts`.

import { PRODUCT_LIST_MAX_PAGE, productListSortSchema } from './catalog.js';

/**
 * The part of WHATWG `URLSearchParams` these rules read and write. A `URLSearchParams` is one, so a
 * caller passes its own; a redirect's query is a `URLSearchParams` built by the runtime.
 */
export interface ListingPageQuery {
  get(name: string): string | null;
  getAll(name: string): string[];
  has(name: string): boolean;
  set(name: string, value: string): void;
  delete(name: string): void;
  toString(): string;
}

/**
 * WHATWG `URLSearchParams`, which every runtime this file runs in provides (Node, the browser, the
 * edge). The package's program declares neither runtime's globals, so only the part used here is
 * declared, as `storefront-address.ts` does for `URL`.
 */
declare const URLSearchParams: new (init: string) => ListingPageQuery;

/** The default page size of a storefront listing; the only canonical one (FR-011). */
export const LISTING_DEFAULT_PAGE_SIZE = 24;

/**
 * What a storefront does with a request's `page`, one of {@link ListingPageParam}'s kinds.
 *
 * @extensible unknown values: answer the request as not found.
 */
export type ListingPageParamKind = 'absent' | 'page' | 'redirect' | 'not-found';

/**
 * How a storefront answers a request's `page` (§2):
 *
 * - `absent` — no `page`: page 1, under today's cursor rules when a `cursor` is present;
 * - `page` — render page `page` (2 or more, written in its canonical spelling);
 * - `redirect` — answer one redirect to the same address with `query`, permanent (308) or
 *   temporary (307); when the storefront answers another redirect for the request (a key
 *   redirect), it carries `query` in the same hop and is temporary when either part is;
 * - `not-found` — answer "not found".
 */
export type ListingPageParam =
  | { kind: Extract<ListingPageParamKind, 'absent'> }
  | { kind: Extract<ListingPageParamKind, 'page'>; page: number }
  | { kind: Extract<ListingPageParamKind, 'redirect'>; query: ListingPageQuery; permanent: boolean }
  | { kind: Extract<ListingPageParamKind, 'not-found'> };

/**
 * The listing's default ordering (§1): `sort` absent, `relevance` or `-createdAt` — one order
 * without a text query, newest first. A value the listing does not recognise reads as absent, as
 * the storefront's sort parameter does, so a raw or a parsed value answers alike.
 */
export function isDefaultListingOrder(sort: string | undefined): boolean {
  const parsed = productListSortSchema.safeParse(sort);
  if (!parsed.success) return true;
  return parsed.data === 'relevance' || parsed.data === '-createdAt';
}

/**
 * A numbered listing (FR-001): the default ordering, no price bound, no attribute filter beyond a
 * landing page's own (`attributeFilterCount` counts only the others), and no text query (`q`: a
 * non-blank one is present). Any page size.
 */
export function isNumberedListing(state: {
  readonly sort: string | undefined;
  readonly priceBound: boolean;
  readonly attributeFilterCount: number;
  readonly q: boolean;
}): boolean {
  return isDefaultListingOrder(state.sort) && !state.priceBound && state.attributeFilterCount === 0 && !state.q;
}

/**
 * A canonical state (FR-020, FR-021): a numbered listing at the default page size (`limit` absent
 * or {@link LISTING_DEFAULT_PAGE_SIZE}). The view is ignored.
 */
export function isCanonicalListingState(state: { readonly numbered: boolean; readonly limit: number | undefined }): boolean {
  return state.numbered && (state.limit === undefined || state.limit === LISTING_DEFAULT_PAGE_SIZE);
}

const DIGITS = /^[0-9]+$/;
const MAX_PAGE_DIGITS = String(PRODUCT_LIST_MAX_PAGE).length;

/**
 * Reads `page` from a request's raw query (§2), before the listing's key is resolved. `numbered`
 * is {@link isNumberedListing} for the request. The query passed in is not changed; a redirect
 * carries a new one with every other parameter kept in its place.
 *
 * - A repeated `page`, or one that is not decimal digits, is zero, or is above
 *   {@link PRODUCT_LIST_MAX_PAGE} — not found, on every listing.
 * - `page=` or page 1 in any spelling — the address without `page` (308), on every listing.
 * - A `cursor` beside a `page` is dropped (308).
 * - Leading zeros are dropped (308).
 * - Page 2 or more on a listing that is not numbered — the address without `page` (307).
 * - One redirect for all of them, temporary when any part is.
 */
export function readListingPageParam(query: ListingPageQuery, options: { readonly numbered: boolean }): ListingPageParam {
  const values = query.getAll('page');
  if (values.length === 0) return { kind: 'absent' };
  if (values.length > 1) return { kind: 'not-found' };
  const raw = values[0] as string;

  let page = 1;
  if (raw !== '') {
    if (!DIGITS.test(raw)) return { kind: 'not-found' };
    const digits = raw.replace(/^0+/, '');
    if (digits === '' || digits.length > MAX_PAGE_DIGITS) return { kind: 'not-found' };
    page = Number(digits);
    if (page > PRODUCT_LIST_MAX_PAGE) return { kind: 'not-found' };
  }

  const dropsCursor = query.has('cursor');
  const dropsPage = page === 1 || !options.numbered;
  const respells = !dropsPage && raw !== String(page);
  if (!dropsCursor && !dropsPage && !respells) return { kind: 'page', page };

  const target = new URLSearchParams(query.toString());
  target.delete('cursor');
  if (dropsPage) target.delete('page');
  else target.set('page', String(page));
  return { kind: 'redirect', query: target, permanent: page === 1 || options.numbered };
}

/**
 * The page numbers the control links from `current` in a series of `total` (FR-030): the first and
 * the last page, the pages at distance 1 and 2, and the pages at distance 10, 100, 1 000, … that
 * exist — ascending, without `current`. Empty for a series of one page. Every page of a series of
 * up to {@link PRODUCT_LIST_MAX_PAGE} pages is at most 17 hops from page 1, through at most 14 links
 * a page (SC-004).
 *
 * The count a `total` comes from may be older than the page being shown, so `current` can be beyond
 * it: `total` is then read as `current`, the current page is the last one, and no link points past
 * it. A control that shows a last page shows the same one.
 */
export function listingPageLinks(current: number, total: number): number[] {
  const last = Math.max(total, current);
  if (last <= 1) return [];
  const candidates = [1, last, current - 2, current - 1, current + 1, current + 2];
  for (let step = 10; step < last; step *= 10) candidates.push(current - step, current + step);
  candidates.sort((a, b) => a - b);
  const links: number[] = [];
  for (const page of candidates) {
    if (page < 1 || page > last || page === current || page === links[links.length - 1]) continue;
    links.push(page);
  }
  return links;
}
