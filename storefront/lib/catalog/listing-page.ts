import type { Metadata } from 'next';
import {
  isCanonicalListingState,
  isNumberedListing,
  readListingPageParam,
  type ListingPageParam,
} from '@endora-commerce/contracts';
import { parsePriceBound, parseSortParam } from '../catalog-price-query';
import { format } from '../i18n/format';
import type { Translator } from '../i18n/messages';

/**
 * `specs/221-numbered-pagination/` (`contracts/listing-pages.md` §1 – §3) — how the category page
 * and `/catalog` read a request's `page`, apart from the pages so both read it alike and so
 * `generateMetadata` reads it as the page component does. The rules themselves are the published
 * helpers in `@endora-commerce/contracts`; this only turns the App Router's query into their input.
 */

/** The request's query, as the App Router hands it to a page. */
export type ListingSearchParams = Record<string, string | string[] | undefined>;

export interface ListingPageRequest {
  /** What to do with `page`: render, redirect once, or answer not found. */
  readonly param: ListingPageParam;
  /** A numbered listing (FR-001): default ordering, no price bound, no filter, no text query. */
  readonly numbered: boolean;
  /** A numbered listing at the default page size (FR-020); the view is ignored. */
  readonly canonical: boolean;
  /** The page to render: N for `?page=N`, 1 otherwise. */
  readonly page: number;
}

/** The query as a `URLSearchParams`, every value of a repeated parameter kept in its place. */
export function listingSearchParams(raw: ListingSearchParams): URLSearchParams {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) query.append(name, one);
  }
  return query;
}

/**
 * Reads `page` from the raw query, before anything else is read (FR-004). `textQuery` says whether
 * the request carries a non-blank text query — `/catalog`'s `q`; the category page has none.
 *
 * `landingPage`: the request is for a filter landing page (`specs/218-filter-landing-pages/`), whose
 * own filters do not end the numbering. The query's filters are not counted then: they repeat the
 * page's own, or make another state, which the landing page answers with a redirect without `page`.
 */
export function readListingPageRequest(
  raw: ListingSearchParams,
  options: { readonly textQuery: boolean; readonly landingPage?: boolean },
): ListingPageRequest {
  const numbered = isNumberedListing({
    sort: parseSortParam(raw['sort']),
    priceBound: parsePriceBound(raw['minPrice']) !== undefined || parsePriceBound(raw['maxPrice']) !== undefined,
    attributeFilterCount: options.landingPage ? 0 : Object.keys(raw).filter((name) => raw[name] !== undefined && /^filter\[attr\.[^\]]+\]$/.test(name)).length,
    q: options.textQuery,
  });
  const limit = typeof raw['limit'] === 'string' ? Number(raw['limit']) : undefined;
  const param = readListingPageParam(listingSearchParams(raw), { numbered });
  return {
    param,
    numbered,
    canonical: isCanonicalListingState({ numbered, limit: limit === 48 || limit === 96 || limit === 24 ? limit : undefined }),
    page: param.kind === 'page' ? param.page : 1,
  };
}

/** Whether `/catalog`'s `q` is a text query: present and not only blanks. */
export function hasTextQuery(raw: ListingSearchParams): boolean {
  const q = raw['q'];
  return (Array.isArray(q) ? q : q === undefined ? [] : [q]).some((one) => one.trim() !== '');
}

/** `path` with `query` appended, or `path` alone when the query is empty. */
export function withListingQuery(path: string, query: { toString(): string }): string {
  const qs = query.toString();
  if (!qs) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${qs}`;
}

/**
 * Page N's canonical (FR-020, FR-021): `address?page=N` for page 2 or more of a canonical state,
 * the bare address otherwise — `address` being the listing's canonical address, language prefix
 * included, with nothing else in its query.
 */
export function listingPageCanonical(address: string, page: number, canonicalState: boolean): string {
  return canonicalState && page >= 2 ? `${address}?page=${String(page)}` : address;
}

/** `text` followed by " – page N" in the page's language (`commerce.listing.pageSuffix`). */
export function withPageSuffix(t: Translator, text: string, page: number): string {
  return format(t('commerce.listing.pageSuffix'), { title: text, page: String(page) });
}

/**
 * Page N's title, description and sharing card (FR-023): each followed by " – page N" from page 2,
 * after any SEO override has been laid over them, and the card's title and description equal to the
 * page's. A page without a description gets none. Page 1's head is returned as it is.
 */
export function listingPageHeadFields<T extends Pick<Metadata, 'title' | 'description' | 'openGraph'>>(
  head: T,
  page: number,
  t: Translator,
): T {
  if (page < 2) return head;
  const title = typeof head.title === 'string' ? withPageSuffix(t, head.title, page) : head.title;
  const description = typeof head.description === 'string' ? withPageSuffix(t, head.description, page) : head.description;
  const out: T = { ...head, title };
  if (description !== undefined) out.description = description;
  if (head.openGraph) {
    const ogDescription =
      typeof description === 'string'
        ? description
        : typeof head.openGraph.description === 'string'
          ? withPageSuffix(t, head.openGraph.description, page)
          : head.openGraph.description;
    out.openGraph = {
      ...head.openGraph,
      ...(typeof title === 'string' ? { title } : {}),
      ...(ogDescription !== undefined ? { description: ogDescription } : {}),
    };
  }
  return out;
}
