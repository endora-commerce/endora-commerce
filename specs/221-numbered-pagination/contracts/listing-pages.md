# Contract: numbered listing pages on the storefront

**Owner**: the reference storefront (`storefront/`), with the pure rules in
`packages/contracts/src/listing-pages.ts` (+ `listing-pages.vectors.ts`) so a custom storefront applies
the same ones. Applies to the category route (`/c/[slug]`) and spec 218's landing route
(`/c/[slug]/[landing]`). Not to `/catalog`, `/search` or the blog (spec.md *Out of scope*).
Spec: FR-001 – FR-005, FR-010 – FR-032.

## 1. Terms — one definition each

- **Listing address** `A`: the category's address `paths.canonical` from spec 214's resolve, or the
  landing page's bare address (spec 218 FR-018) — language prefix included.
- **Default ordering**: the parsed `sort` (`parseSortParam`, `storefront/lib/catalog-price-query.ts`;
  an unrecognised value parses to absent) is absent, `relevance` or `-createdAt`. Without `q` the
  three are one order, `created_at desc, id desc` (`#keysetFor`), so they are one series.
  `isDefaultListingOrder` below is the only place this is decided; vector: `{ sort: '-createdAt' }` →
  default, canonical when nothing else disqualifies it, canonical address without `sort`.
- **Numbered state** (FR-012): default ordering and no price bound (`minPrice`/`maxPrice`). Filters
  and the page sizes 24, 48, 96 do not matter *(OQ-13 (a); under (b) only a canonical state is
  numbered)*.
- **Canonical state** (FR-020): numbered, no `filter[attr.*]` beyond a landing page's own, `limit`
  absent or 24; `view` ignored.

## 2. Reading `page`, and the one redirect

**Order** (FR-004): `readListingPageParam` runs on the raw query **first** — pure, no I/O, before
spec 214's key resolution. Then:

1. `not-found` → "not found", nothing resolved.
2. The key is resolved (spec 214). A key redirect carries the **normalised** query (`categoryForKey`
   appends the query it is handed); spec 218's FR-013 / FR-014 redirects likewise.
3. Exactly one redirect is answered when any of {key redirect, landing redirect, page normalisation}
   applies: **temporary (307)** when any part is temporary — spec 214's key of another channel
   language (307, `resolution.ts`), spec 218 FR-013's slug of another language, the state rows below
   — otherwise **permanent (308)**.
4. Otherwise render, and decide "past the end" from the listing's answer (§5).

| Request (other parameters kept unless stated) | Answer | Status |
| --- | --- | --- |
| no `page` | render page 1 (cursor rules of today if `cursor` present) | — |
| `page=` (empty) | redirect → without `page` | 308 |
| `page=1` (or `page=0…01`) | redirect → without `page` | 308 |
| `page=0…0N`, N ≥ 2 (leading zeros) | redirect → `page=N` | 308 |
| `page=N`, N ≥ 2, decimal digits only, N ≤ 25 000, numbered state | render page N (§5) | — |
| `page` and `cursor` | redirect → without `cursor` | 308 |
| `page` in a state that is not numbered (name or price ordering, price bound) | redirect → without `page` | **307** |
| `page` repeated (`page=2&page=3`) | not found | — |
| `page` with a sign, a fraction, an exponent, letters, `0`, or > 25 000 | not found | — |

Rows combine: `?sort=price&page=03&cursor=x` is one 307 to `?sort=price`. Why 307 for the state row:
it follows FR-012, which rulings on OQ-3 and OQ-13 (or a later feature numbering name orders) may
change, and a permanent redirect cached by browsers would outlive that; the spelling rows only
respell an address and stay right whatever is ruled.

```ts
// packages/contracts/src/listing-pages.ts
export type ListingPageParam =
  | { kind: 'absent' }
  | { kind: 'page'; page: number }                                       // N ≥ 2, canonical spelling
  | { kind: 'redirect'; query: URLSearchParams; permanent: boolean }    // normalised query
  | { kind: 'not-found' };

/** §1 — the single definition of the default ordering. */
export function isDefaultListingOrder(sort: string | undefined): boolean;

/** FR-012 — whether the state has page numbers. */
export function isNumberedListingState(state: { sort: string | undefined; priceBound: boolean }): boolean;

/** FR-002, FR-003 — one decision over the whole query; pure, no I/O. */
export function readListingPageParam(
  query: URLSearchParams,
  options: { numbered: boolean },
): ListingPageParam;

/** FR-020 — whether a state's page N ≥ 2 is self-canonical. */
export function isCanonicalListingState(state: {
  attributeFilterCount: number;   // beyond a landing page's own
  priceBound: boolean;
  sort: string | undefined;
  limit: number | undefined;
}): boolean;

/** FR-030 — the page numbers the control links from `current` in a series of `total` pages. */
export function listingPageLinks(current: number, total: number): number[];   // ascending, no `current`
```

The vectors file holds the table above as cases (with their statuses and combined rows), the
default-ordering and canonical-state cases of §1, the link sets of §4 (including spec.md US2's
examples) and SC-004's sweep of totals; it is run by the contracts, the storefront and any custom
storefront's tests.

## 3. The head: spec 220's resolver with page N's own head as S (FR-020 – FR-025)

The route builds `PageHeadInput` (`specs/220-page-robots-canonical/contracts/page-head-resolution.md`
§6) and takes robots, canonical and alternates from `resolvePageHead`. This feature defines only
**S**, page N's own head; every other input is the existing owner's.

| Input | Category `/c/<key>` | Landing `/c/<key>/<slug>` |
| --- | --- | --- |
| **S** `own.canonical` | canonical state, N ≥ 2: `A?page=N`; otherwise `A` | the same, with the landing's `A` |
| **S** `own.languages` | N = 1: today's (language versions, `x-default`); N ≥ 2: **none** (OQ-5) | N = 1: spec 218 FR-012; N ≥ 2: none |
| **R** | none | none |
| **E** | — | empty landing version (218 FR-023) |
| **F** | `listingIsNoindex` (218 FR-070) | never (218 FR-019) |
| **P**, **C** | the category's directives at (channel, language), every page number (ruling OQ-6) | **none** (220 §3c): the category's directives do not reach a landing page |

Results that follow (220 §2; D, the channel's default robots, added by the middleware as today):

| Case | Meta robots | Canonical | Alternates |
| --- | --- | --- | --- |
| P `noindex` (category) — with or without `nofollow` | `noindex, follow` / `noindex, nofollow` | — | — |
| F or E | `noindex, follow` (+ `nofollow` if P says so) | — | — |
| C active (category), no `noindex` | none, or `nofollow` from P | T, the target's bare address | — |
| otherwise | none, or `nofollow` from P | S's canonical | S's alternates minus excluded versions (none for N ≥ 2) |
| past the end, empty page N ≥ 2, invalid `page` | "not found" (§2, §5) | — | — |

**Before spec 220 is on the route's base**, P and C are absent: the route applies the two rows that
remain (F or E → `noindex, follow` without canonical; otherwise S) itself, as spec 218's
`listingMetadata` does today; when `resolvePageHead` is present it is called with `directives: null`
and gives the same answer. Spec 220 wires P and C (`plan.md` § Delivery).

Title and description (not the resolver's): for N ≥ 2, `"{title} – page {page}"` /
`"{title} – strona {page}"` after SEO overrides (`withSeoMetaOverrides`); description likewise when
non-empty; `openGraph.title`/`description` equal them (`commerce.listing.pageSuffix`).

- The canonical is written exactly `A` + `?page=` + N: no other parameter, no trailing `&`.
- `check:storefront-indexability` requires a `canonical` or `robots: { index: false }` per metadata
  object; every row satisfies it.

## 4. The pagination control (FR-030 – FR-032)

`storefront/components/Pagination.tsx` gains a **numbered mode**. `mode` is **optional and defaults to
`'cursor'`**, so its existing callers — `/catalog` (`app/(catalog)/catalog/page.tsx`) and
`account/notifications` — are unchanged; the blog has its own control.

```ts
export function Pagination(props:
  | { mode?: 'cursor'; basePath: string; baseQuery: Record<string, string>; nextCursor: string | null;
      hasMore: boolean; locale: string; label?: string }
  | { mode: 'numbered'; basePath: string; baseQuery: Record<string, string>; page: number;
      totalPages: number; locale: string }
): ReactNode;
```

- Renders nothing when `totalPages ≤ 1`.
- Links: previous (`rel="prev"`, absent on page 1), next (`rel="next"`, absent on the last page), and
  `listingPageLinks(page, totalPages)` in ascending order with `…` between non-consecutive numbers;
  the current page as text with `aria-current="page"`.
- Every link is `LocalizedLink` (server-rendered `<a href>`), `href = basePath + query(baseQuery minus
  page, cursor) + (n ≥ 2 ? page=n : '')`.
- `<nav aria-label>` = `commerce.listing.pagination` (existing); each number's accessible name =
  `commerce.listing.pageLink` ("Page {page}" / "Strona {page}"); previous/next =
  `pagination.previous` (new, `core.ts`) / `pagination.next` (existing).
- Design tokens and primitives as the cursor button today (`btn btn--outline btn--sm`); touch targets
  ≥ 44 px on mobile (`.claude/skills/ux-laws/SKILL.md`); designer review before the PR merges.

Links elsewhere (FR-032): `CatalogToolbar` (sort, page size) and `FilterPanel` / `MobileFilterSheet`
(filters, clear) drop `page` as they drop `cursor` today; the view switch keeps it.

## 5. Rendering page N

- **What is sent**: for a numbered state the page asks the listing with `page` — `page: N`, and
  `page: 1` for the first page, to receive `pageInfo`. The **address** never carries
  `page=1` (§2); that is a different thing from the API request. A state that is not numbered, and any
  request carrying `cursor`, asks without `page` as today.
- **Who decides "not found"** (FR-003): the page body, from the listing's answer for the requesting
  visitor — N > `pageInfo.totalPages`, or N ≥ 2 with no product. Never `generateMetadata`, never a
  figure cached for another visitor: a signed-in buyer's series can be longer than the anonymous one.
- `pageInfo` absent (an older backend, or page 1 while boundary computations are saturated) ⇒ today's
  rendering: cursor control, today's head.
- A `429` from the listing (page N ≥ 2 while computations are saturated, `contracts/page-map.md` §5) is
  handled as any failed listing read is today: an error answer, never "not found".
- `getCategoryPageContent` (and spec 218's introduction and footer) are read only when N = 1 and no
  cursor is present.
- `ItemList.itemListElement[i].position = (N − 1) × pageSize + i + 1`; `numberOfItems` stays the
  page's count.
- The result line (`CatalogToolbar`, today `1–{shown}`) shows `{from}–{to}` with
  `from = (N − 1) × pageSize + 1`, `to = from + shown − 1`; the count under the heading shows
  `pageInfo.totalItems` when present (today: `node.productCount`).

## 6. Sitemap

No sitemap source lists an address with `page` (FR-027). Spec 217's sources emit bare paths
(`SitemapEntry.path` has no `?`, its FR-018), so this is an assertion added to the storefront's sitemap
tests, not a code change.
