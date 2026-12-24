# Contract: numbered listing pages on the storefront

**Owner**: the reference storefront (`storefront/`), with the pure rules in
`packages/contracts/src/listing-pages.ts` (+ `listing-pages.vectors.ts`) so a custom storefront applies
the same ones. Applies to the category route (`/c/[slug]`), `/catalog`
(`storefront/app/(catalog)/catalog/page.tsx`) and spec 218's landing route (`/c/[slug]/[landing]`).
Spec: FR-001 – FR-005, FR-010 – FR-033.

## 1. Terms — one definition each

- **Listing address** `A`: a category's `paths.canonical` (spec 214's resolve), `/catalog`, or a
  landing page's bare address (spec 218 FR-018) — language prefix included.
- **Default ordering**: the parsed `sort` (`parseSortParam`, `storefront/lib/catalog-price-query.ts`;
  an unrecognised value parses to absent) is absent, `relevance` or `-createdAt` — one order without
  `q`, `created_at desc, id desc`. `isDefaultListingOrder` is the only place this is decided.
- **Numbered listing** (FR-001): default ordering, no price bound, no `filter[attr.*]` beyond a landing
  page's own, no `q`. Any page size.
- **Canonical state** (FR-020): a numbered listing with `limit` absent or 24; `view` ignored.

## 2. Reading `page`, and the one redirect

**Order** (FR-004): `readListingPageParam` runs on the raw query first — pure, before spec 214's key
resolution. Then: `not-found` → "not found"; otherwise the key is resolved and a key redirect (or
spec 218's FR-013 / FR-014 redirect) carries the normalised query; one redirect is answered when any of
them applies, **307** when any part is temporary (spec 214's key of another language, spec 218
FR-013's slug of another language, the state row below), else **308**; otherwise render (§5).

| Request (other parameters kept) | Answer | Status |
| --- | --- | --- |
| no `page` | page 1 (by cursor, 24 products by default, if `cursor` present) | — |
| `page=` or `page=1` (`page=0…01`) | → without `page` | 308 |
| `page=0…0N`, N ≥ 2 | → `page=N` | 308 |
| `page=N`, 2 ≤ N ≤ 25 000, digits only, numbered listing | render page N | — |
| `page` and `cursor` | → without `cursor` | 308 |
| `page` on a listing that is not numbered | → without `page` | **307** |
| `page` repeated, signed, fractional, `0`, letters, > 25 000 | not found | — |

Why 307 for the state row: it follows a scope rule (ruling OQ-13) a later feature may widen, and a
cached 308 would outlive that; the spelling rows are right whatever is ruled.

```ts
// packages/contracts/src/listing-pages.ts
/** The part of WHATWG `URLSearchParams` these rules read and write; a `URLSearchParams` is one. */
export interface ListingPageQuery {
  get(name: string): string | null;
  getAll(name: string): string[];
  has(name: string): boolean;
  set(name: string, value: string): void;
  delete(name: string): void;
  toString(): string;
}

/** @extensible unknown values: answer the request as not found. */
export type ListingPageParamKind = 'absent' | 'page' | 'redirect' | 'not-found';
export type ListingPageParam =
  | { kind: 'absent' }
  | { kind: 'page'; page: number }                                     // N ≥ 2, canonical spelling
  | { kind: 'redirect'; query: ListingPageQuery; permanent: boolean }  // a URLSearchParams at run time
  | { kind: 'not-found' };

export function isDefaultListingOrder(sort: string | undefined): boolean;
export function isNumberedListing(state: {
  sort: string | undefined; priceBound: boolean; attributeFilterCount: number; q: boolean;
}): boolean;                                             // attributeFilterCount beyond a landing page's own
export function readListingPageParam(query: ListingPageQuery, options: { numbered: boolean }): ListingPageParam;
export function isCanonicalListingState(state: { numbered: boolean; limit: number | undefined }): boolean;
/** FR-030 — the page numbers linked from `current` in a series of `total`; ascending, no `current`. */
export function listingPageLinks(current: number, total: number): number[];
```

The vectors hold the table with statuses and combined rows, the §1 cases (`sort=-createdAt` is
default and canonical), spec.md US2's link examples and SC-004's sweep.

## 3. The head (FR-020 – FR-025)

The route builds spec 220's `PageHeadInput`
(`specs/220-page-robots-canonical/contracts/page-head-resolution.md` §6); this feature defines only
**S**, page N's own head:

| Input | Category | `/catalog` | Landing page |
| --- | --- | --- | --- |
| **S** canonical | canonical state, N ≥ 2: `A?page=N`; otherwise `A` | same | same |
| **S** languages | N = 1: today's; N ≥ 2: none | same | N = 1: spec 218 FR-012; N ≥ 2: none |
| **R** | — | `q` non-blank (never numbered) | — |
| **E** | — | — | empty version (218 FR-023) |
| **F** | 218 FR-070 (filtered, never numbered) | same | never |
| **P**, **C** | the category's, every page number | none | none (220 §3c) |

Results (220 §2; the channel's default robots added by the middleware as today): a `noindex` (P, R, E
or F) → no canonical, no alternates; else an active C → the target's bare address, no alternates; else
S's canonical and alternates minus excluded versions; P's `nofollow` on every page. Page N ≥ 2's title and
description: `"{title} – page {page}"` / `"{title} – strona {page}"` after SEO overrides (`commerce.listing.pageSuffix`); Open Graph equal. A category without a
description override has no description on any page number (FR-023). The canonical is exactly
`A?page=N`.

## 4. The pagination control (FR-030 – FR-033)

`storefront/components/Pagination.tsx` gains a numbered mode; `mode` is optional and defaults to
`'cursor'`, so `account/notifications` and every non-numbered state are unchanged.

```ts
export function Pagination(props:
  | { mode?: 'cursor'; basePath: string; baseQuery: Record<string, string>; nextCursor: string | null;
      hasMore: boolean; locale: string; label?: string }
  | { mode: 'numbered'; basePath: string; baseQuery: Record<string, string>; page: number;
      hasMore: boolean; totalPages: number | null; locale: string }
): ReactNode;
```

- `totalPages` known: previous, next, `listingPageLinks(page, totalPages)` with `…` gaps, current page
  as text with `aria-current="page"`; nothing when `totalPages ≤ 1`.
- `totalPages` null (count unknown, FR-033): previous (N ≥ 2), "Page N" marked `aria-current`, and
  next (when `hasMore`); without "Page N" while the count is still being read (issue #2876).
- Links are `LocalizedLink` `<a href>`: `basePath + query(baseQuery minus page, cursor) + (n ≥ 2 ?
  page=n : '')`, with `rel="prev"` / `rel="next"`.
- Names: `nav` `commerce.listing.pagination` (existing); numbers `commerce.listing.pageLink`; previous
  `pagination.previous` (new, `core.ts`); next `pagination.next` (existing). Existing button
  primitives; touch targets ≥ 44 px; designer review.

`CatalogToolbar` (sort, page size) and `FilterPanel` / `mobile/MobileFilterSheet` (filters, clear) drop
`page` as they drop `cursor` today; the view switch keeps it.

## 5. Rendering page N

- The page reads the listing with `page: N` (`page: 1` on page 1, so the fallback "next" is a numbered
  link) and, **in parallel**, the count (`GET /api/v1/catalog/product-count`). The products render from
  the listing answer; the control is inside a `Suspense` boundary that awaits the count, so page 1
  never waits for the count to show products and the server-rendered HTML still carries the full
  control once the count arrives. A failed, timed-out (`null`) or missing count renders the
  previous/next form (FR-033).
- "Not found" (FR-003) is decided in the page component from the listing answer for the requesting
  visitor — N ≥ 2 with `data: []` — **awaited before the `Suspense` boundary** and before anything is
  streamed, so `notFound()` sets the status to 404. Inside the boundary it would be too late: the
  response would already have gone out as 200. Never in `generateMetadata`, never from the count. The
  listing answer itself may already be past-the-end without a product read, when the backend holds a
  count for the visitor's audience (`storefront-api.md` §1).
- `pageInfo` absent ⇒ older backend ⇒ today's rendering.
- Introductions are read only when N = 1 and no cursor is present.
- `ItemList.itemListElement[i].position = (N − 1) × pageSize + i + 1`.
- The toolbar's result line (today `1–{shown}`) shows `{from}–{to}`, `from = (N − 1) × pageSize + 1`.
- `/catalog` and `/search` show no number of products under their heading: the page's own length is not
  the listing's, and the listing's count arrives after the heading is sent.

## 6. Sitemap

No sitemap source lists an address with `page` (FR-027): spec 217's entries are bare paths (its
FR-018). An assertion in the `seo` module's `sitemap-renderer.test.ts`, not a code change.
