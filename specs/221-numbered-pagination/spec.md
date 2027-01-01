# Feature Specification: Stable numbered pagination with self-canonical pages for category and landing listings

**Feature Branch**: `feat/221-numbered-pagination`
**Scope**: category pages (`/c/<key>`), the whole-catalogue listing `/catalog`, and filter landing
pages (`/c/<key>/<slug>`) — each unfiltered, under the default order.
**Created**: 2026-12-22 · **Revised**: 2026-12-22 (new measurements after issue #2845; coordinator and
owner rulings)
**Status**: Implemented; re-read against the merged code on 2026-12-24 (T060). Every open question is
ruled (see *Rulings*). Target release 0.117.0.
**Input**: GitHub issue #2698 ("Stable numbered pagination with self-canonical pages for category and
landing listings"). Related: #2845 (listing availability plan, fixed first in PR #2848 at
`f8311955ab`, whose joined form also serves the filter counts), #2668 →
`specs/218-filter-landing-pages/` (landing pages; ruling OQ-3 kept page 2+ canonicalising to page 1
and named this issue as its follow-up), #2667 → `specs/217-sitemap-index/` (ruling OQ-8: no
paginated listing page in a sitemap; FR-018: bare entries), #2670 → `specs/214-category-url-keys/`
(category addresses, the key redirect that carries the query), #2666 → `specs/213-url-redirects/`,
#2689 → `specs/220-page-robots-canonical/` (per-page directives; its resolver takes this feature's
page-N head as its state input S), `specs/171-blog-i18n-authors/` (ruling OR-5: the blog already
pages by `?page=N`), `specs/167-storefront-locale-path/`, `specs/202-product-visibility-rules/`.

## Context

Category listings (`/c/<key>`), the whole-catalogue listing (`/catalog`) and, once spec 218 ships,
filter landing pages (`/c/<key>/<slug>`) paginate with an opaque cursor: one "Next page" link
carrying `?cursor=…` (`storefront/components/Pagination.tsx`). A cursor is not an address a search
engine can rely on, and there is no page 3 to link to from page 1, so every paginated state
canonicalises to the first page (`storefront/app/(catalog)/c/[slug]/page.tsx`, citing
`specs/098-storefront-ssr-seo-a11y-suite/` FR-010/FR-012 as provenance; spec 218 ruling OQ-3). A
product that appears only deep in a listing is reachable by a crawler only through the sitemap.
Google's guidance is the opposite: each page of a series should be reachable through ordinary links
and declare itself canonical at a stable address. The blog already does this
(`specs/171-blog-i18n-authors/` OR-5).

This feature gives the three product listings meant to rank numbered pages under their default
order, with nothing else changed: filtered listings, other orders and search keep "Next".

Cost (research R-3): with the listing's availability condition fixed by issue #2845, a page is read
with a plain `OFFSET` — about 1 ms for page 1, tens of milliseconds for the first hundred pages, and up
to about 2 s for the last page of a 240 000-product catalogue — and the number of pages comes from a
count that costs 25 ms to 1.3 s and is cached for five minutes. An earlier version of this feature
assumed every page cost about 2 s and designed a store of page boundaries around that; the 2 seconds
were a planner misestimate of the availability condition, and that design is withdrawn.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Every page of a category has a stable address of its own (Priority: P1)

A shop's category *Wiertarki* lists 3 000 products, 24 per page. A visitor and a crawler see numbered
pages: page 1 at `/c/wiertarki`, page 2 at `/c/wiertarki?page=2`, up to page 125. Each page names
itself as canonical, so a search engine indexes the series instead of folding it into page 1.

**Why this priority**: it is the issue.

**Independent Test**: open a category with more than one page anonymously, follow the page links, and
read each page's status, product list and head.

**Acceptance Scenarios**:

1. **Given** the category above, **When** an anonymous visitor opens `/c/wiertarki?page=2`, **Then**
   the answer is `200`, the page lists the 25th to 48th products of the listing in its default order,
   and the result line reads "25–48".
2. **Given** the same page, **When** its head is read, **Then** the canonical is
   `/c/wiertarki?page=2` (under the channel's language prefix), the title is the category's title
   followed by " – page 2" (Polish " – strona 2"), the description likewise when an SEO override
   gives one and absent otherwise (FR-023), the robots directive is
   page 1's, and there are no language alternates.
3. **Given** page 1, **Then** its head is exactly today's, except for the borrowed description
   (FR-023).
4. **Given** `/c/wiertarki?page=1`, **Then** the answer is one permanent redirect (308) to
   `/c/wiertarki`, keeping every other parameter.
5. **Given** `/c/wiertarki?page=126` (past the last page), or `?page=2` of an empty category, **Then**
   the answer is "not found".
6. **Given** the operator's introduction content, **Then** it is shown on page 1 only.
7. **Given** page 3, **Then** its `ItemList` gives the products their positions in the whole listing
   (49, 50, …).
8. **Given** the number of products cannot be computed in time, **When** page 1 or page 2 is opened,
   **Then** its products are shown, with "previous" and "next" links instead of page numbers.

---

### User Story 2 — A crawler reaches every page in a few hops (Priority: P1)

The control links the first and last pages, the neighbours of the current page, and pages at distances
of 10, 100, 1 000 … from it, so any page is a few hops from page 1.

**Why this priority**: self-canonical pages no link reaches are no better than today.

**Independent Test**: render the control for a sweep of series lengths up to 25 000 pages and walk the
links from page 1 breadth-first.

**Acceptance Scenarios**:

1. **Given** page 1 of 7 011, **Then** the control links pages 2, 3, 11, 101, 1 001 and 7 011, each a
   plain link (`<a href>`) a crawler follows without running script, and marks page 1 as current.
2. **Given** page 500 of 7 011, **Then** it links 1, 400, 490, 498, 499, 501, 502, 510, 600, 1 500 and
   7 011, plus "previous" (499) and "next" (501).
3. **Given** any series of up to 25 000 pages, **Then** every page is reachable from page 1 in at most
   17 hops.
4. **Given** a link to page 1, **Then** it points at the address without `page`.
5. **Given** the visitor changes a filter, the sort or the page size, **Then** the link has no `page`;
   changing the view (grid or list) keeps it.

---

### User Story 3 — Landing pages and the catalogue paginate the same way (Priority: P1)

A landing page *Wiertarki Bosch* at `/c/wiertarki/bosch` with 300 products has pages `?page=2` …
`?page=13`; `/catalog` has `/catalog?page=2` onwards; each page is self-canonical, with the rules of
User Story 1.

**Why this priority**: landing pages exist to rank (spec 218); `/catalog` reaches products in no
category.

**Independent Test**: with spec 218 delivered, open a landing page with more than one page, and
`/catalog`, and read their pages as in User Story 1.

**Acceptance Scenarios**:

1. **Given** the landing page above, **When** `?page=2` is opened, **Then** it lists the products the
   category would list on its page 2 with *Brand = Bosch* selected, and its canonical is
   `/c/wiertarki/bosch?page=2` — amending spec 218 FR-012 and FR-018 (FR-026).
2. **Given** `/c/wiertarki?filter[attr.brand]=bosch&page=3`, **Then** the answer is spec 218's one
   permanent redirect to `/c/wiertarki/bosch?page=3`.
3. **Given** a landing page's introduction and footer, **Then** both are shown on page 1 only.
4. **Given** an empty landing version (spec 218 FR-023), **Then** page 1 keeps that FR's head and
   `?page=2` answers "not found".
5. **Given** `/catalog?page=2`, **Then** its canonical is `/catalog?page=2`; **given**
   `/catalog?q=drill&page=2`, **Then** it is a search state and keeps "Next" (US6).

---

### User Story 4 — Which states are canonical (Priority: P1)

Only the plain series — no filter beyond a landing page's own, the default order, the default page
size — is a set of self-canonical pages.

**Why this priority**: three page sizes or many orders would publish overlapping series.

**Independent Test**: render the head of a fixture of states and compare it with
`contracts/listing-pages.md` §3.

**Acceptance Scenarios**:

1. **Given** `/c/wiertarki?page=4&view=list`, **Then** the canonical is `/c/wiertarki?page=4`.
2. **Given** `?sort=-createdAt&page=4`, **Then** the canonical is `/c/wiertarki?page=4` (the same
   order); **given** `?limit=48&page=4`, **Then** it is `/c/wiertarki`.
3. **Given** the category's page-level robots directive is "noindex" (spec 220), **Then** every page
   is `noindex` with no canonical; **given** "index, nofollow", **Then** every page carries
   `nofollow` beside its own canonical.
4. **Given** an active canonical override to category B (spec 220), **Then** every page — page 1 and
   page N alike — carries B's bare address as its canonical and no alternates.
5. **Given** the channel's default robots forbids indexing, **Then** every page carries it, as today.
6. **Given** any paginated address, **Then** it is never listed in a sitemap.

---

### User Story 5 — API consumers keep their cursor (Priority: P1)

**Why this priority**: the published listing contract has consumers; the change must be additive.

**Independent Test**: run the existing listing contract tests unchanged; ask for `page=3` and for the
product count.

**Acceptance Scenarios**:

1. **Given** a request without `page`, **Then** the answer is exactly today's.
2. **Given** `page=3`, **Then** the answer lists page 3, says which page and page size it is, and its
   cursor continues after page 3.
3. **Given** `page` with `cursor`, a text query, a list of ids, a change-since date, a non-default
   ordering or a price range, **Then** it is refused with "validation failed" naming `page`.
4. **Given** `page` past the last page, **Then** the answer is an empty list, not an error.
5. **Given** a request for the product count of a listing, **Then** the answer is the number of
   products the caller may see there, or "unknown" when it could not be computed in time.

---

### User Story 6 — Filtered listings, other orders and search keep "Next" (Priority: P2)

**Why this priority**: bounds the feature to the states that rank (ruling OQ-13).

**Acceptance Scenarios**:

1. **Given** `/c/wiertarki?sort=price`, `?sort=name`, `?filter[attr.colour]=red` or `/catalog?q=drill`,
   **Then** the listing shows "Next page" (cursor), not page numbers.
2. **Given** any of them with `page=3`, **Then** the answer is one temporary redirect (307) to the same
   address without `page`.

---

### Edge Cases

- **Products added or removed between two page reads** — pages are cut by position, so a product
  added or removed between a visitor's reads of page N and page N + 1 shifts the later pages by one:
  one product can be shown twice or not at all across the two pages. In a newest-first listing every
  new product moves every later product down one position. Each page is correct as of its own read.
- **The count is stale** (cached up to five minutes): the last-page link and the page-number ladder
  may be off by the products added or removed since; a page that no longer exists answers "not
  found" (its own read decides). A listing that has just grown shows its new last page at once: a page is
  answered without a read only when it starts at least one full page beyond the cached count (FR-043).
  Only a listing that grew by more than a page answers its furthest new pages as past the end, until
  the count expires (at most five minutes).
- **The count is not cached** — page N is read as usual; nothing waits for a count.
- **Different visitors, different pages** — a buyer of an organisation named on an allow-list sees
  more products; whether page N exists is decided by the read for the requesting visitor.
- **Another language has fewer products** (`specs/163-product-data-scopes/`) — page N carries no
  language alternates.
- **Very deep pages** — reading costs grow with depth (about 2 s for the last page of a
  240 000-product catalogue); a read that exceeds the listing's time limit fails with the ordinary
  server error, which crawlers treat as "retry later".
- **A category key changes** (spec 214) — the key redirect carries `page`.
- **`CATALOG_SEARCH_BACKEND=meilisearch`** — numbered pages and the count are read from the database.
- **Malformed `page`** (`02`, empty, `0`, `-1`, `abc`, repeated) — FR-002, FR-003.
- **SEO module off** — page N keeps its self-canonical, suffix and links (FR-070).
- **Landing-pages module off** — every page of a landing address answers "not found".

## Requirements *(mandatory)*

### Functional Requirements

**Addresses (storefront)**

- **FR-001**: Page N ≥ 2 of a **numbered listing** — a category with no filter, a landing page with
  no filter beyond its own, or `/catalog` with no filter and no text query; each under the default
  ordering (no `sort`, `relevance` or `-createdAt`, which are one order) and no price bound — MUST be
  addressed by the listing's address with `page=N` (decimal, no leading zero); page 1 MUST be the
  address without `page`.
- **FR-002**: The storefront MUST normalise `page` with **one** redirect keeping every other
  parameter: `page=1` or empty → without `page`; leading zeros → without them; `page` with `cursor` →
  without `cursor` — each permanent (308); `page` on a listing that is not numbered (filtered, other
  ordering, price bound, text query) → without `page`, temporary (307).
- **FR-003**: The storefront MUST answer "not found" for page N ≥ 2 whose read **for the requesting
  visitor** returns no product; for a `page` that is not a positive decimal integer; above the
  platform maximum (FR-040); and for a repeated `page`. The decision MUST be taken before any part of
  the page is streamed — outside the boundary that waits for the count — so that the response status
  is 404, never a 200 with a "not found" body.
- **FR-004**: `page` MUST be normalised from the query before the listing's key is resolved, and a
  redirect the storefront already answers for the request (spec 214's key redirect, spec 218 FR-013
  and FR-014) MUST carry the normalised query in the same hop; the redirect is temporary when any part
  of it is, otherwise permanent. No request takes two redirects because of this feature.
- **FR-005**: An address carrying `cursor` and no `page` MUST be served from the cursor's position, as
  today, at the page size FR-011 names.

**Listing content**

- **FR-010**: Page N MUST list the products at positions (N − 1) × size + 1 … N × size of the listing
  in its order, for the requesting visitor, with every visibility and pricing rule the listing applies
  today.
- **FR-011**: The default page size is 24 (48 and 96 offered); only 24 is canonical. Every storefront
  listing without a chosen size — filtered, re-sorted, searched and cursor listings included — MUST
  read 24 products, sent explicitly; the API's own default (50) does not change.
- **FR-012**: Every listing that is not numbered (FR-001) MUST keep "Next page" by cursor. `/search`
  has no page numbers: it MUST ignore `page`, with no redirect.
- **FR-013**: The product count MUST be the count for the requesting visitor's audience and MUST never
  be served to another audience.
- **FR-014**: Introduction content (a category's; a landing page's introduction and footer) MUST be
  shown on page 1 only.
- **FR-015**: Where the listing publishes an `ItemList` (categories and landing pages; `/catalog` has
  none), it MUST give each product its position in the whole listing, and the result line MUST
  show the page's range of positions.

**Page head**

- **FR-020**: Page N ≥ 2 of a **canonical state** — a numbered listing at the default page size, any
  view — MUST have `<listing address>?page=N` as its own canonical, under the language prefix, with
  nothing else in its query.
- **FR-021**: Page N ≥ 2 at another page size MUST have the bare listing address as its own canonical.
- **FR-022**: Page N ≥ 2 MUST have no language alternates and no `x-default` of its own.
- **FR-023**: Page N ≥ 2 MUST carry its title, and its meta description when it has one, followed by
  " – page N" (Polish " – strona N"), after any SEO override; its social-preview title and description
  MUST equal them. A category page has a description only when an SEO override gives it one, on every
  page number: the shop's general sentence MUST NOT appear on it, neither as the description nor on
  the sharing card. The same holds for every page about one thing — a product, a content page, a blog
  entry, a filter landing page. The shop's own pages keep the sentence, `/catalog` and the blog's index
  and tag lists with the suffix from page 2; a blog category's own description takes the suffix too.
  *(Coordinator ruling of 2026-12-23, issue #2955; page N used to carry the general sentence with the
  suffix. The blog's lists: coordinator ruling of 2026-12-24.)*
- **FR-024**: Page N's robots, canonical and alternates MUST be spec 220's `resolvePageHead` with page
  N's own head (FR-020 – FR-022) as S and the other inputs from their owners.
- **FR-025**: A category's `noindex` or active canonical override MUST decide every page number
  (spec 220 FR-015). Landing pages and `/catalog` have no page-level directives (spec 220 §3c).
- **FR-026**: For page N ≥ 2 of a canonical state this feature supersedes the rule that every
  pagination state canonicalises to the bare listing address (spec 098 FR-010/FR-012, provenance;
  spec 218 ruling OQ-3) and amends spec 218 FR-012 and FR-018; spec 218's spec MUST carry a pointer.
- **FR-027**: No sitemap MUST list an address carrying `page` (spec 217 FR-018, ruling OQ-8).

**Links**

- **FR-030**: The control MUST render, as plain links reachable without script, previous and next;
  page 1 and the last page; the pages at distance 1 and 2; and the pages at distance 10, 100, 1 000, …
  that exist. It MUST mark the current page without linking it, show a gap between non-consecutive
  numbers, and render nothing for a single-page listing.
- **FR-031**: Every link MUST be the listing's own address for that page (FR-001), carrying the other
  parameters except `cursor`.
- **FR-032**: Links that change a filter, the ordering or the page size MUST drop `page`; a view change
  MUST keep it.
- **FR-033**: The products of a page MUST NOT wait for the count: when the count is unknown, the page
  MUST render its products with previous and next links only. A count that stays unknown adds "Page N"
  between them; one that is still being read does not (issue #2876).

**API (`@endora-commerce/contracts`, catalog module)**

- **FR-040**: The storefront product listing MUST accept an optional `page` (1 to a published maximum
  of 25 000) answered by position, with `limit` at most 96 (the largest page size the storefront
  offers), so a page's offset stays below 2.4 million rows; without `page`, request and answer MUST be
  exactly today's.
- **FR-041**: With `page`, the answer MUST add the page and page size, its cursor MUST continue after
  the page's last product, and `hasMore` MUST say whether a product follows.
- **FR-042**: `page` with `cursor`, `q`, `ids`, `changedSince`, an ordering other than the default or a
  price bound MUST be refused `400 VALIDATION_FAILED` naming `page`; an out-of-range `page` likewise;
  `page` with a `limit` above 96 MUST be refused `400 VALIDATION_FAILED` naming `limit`.
- **FR-043**: `page` past the last page MUST answer `200` with no product. When the listing's count is
  cached for the caller's audience and page N starts at least one full page beyond it —
  (N − 1) × size ≥ count + size — the answer MUST be given without reading products; a page starting
  nearer than that MUST be read, so that a listing that has just grown answers its new last page; when
  no count is cached, the page MUST be read as any other, without waiting for
  a count.
- **FR-044**: `page` and the count MUST be answered from the database whatever the search backend.
- **FR-045**: The contract change MUST be additive and carry a changeset per published package.
- **FR-046**: A product-count read MUST accept the listing's category and attribute filters and answer
  the number of products the caller may see, or `null` when it could not be computed within the time
  limit.

**Cost bounds**

- **FR-050**: Numbered page reads and the count MUST each run under a statement time limit (5 s); a
  page read that hits it fails with the ordinary server error, as any failed listing read does (ruling:
  no new error code); a count that hits it answers `null`.
- **FR-051**: A count MUST be cached per listing, channel, language and audience for five minutes, a
  count that hit the time limit MUST be remembered as unknown for about 60 s rather than recomputed on
  each request, and concurrent requests for an uncached count in one process MUST share one
  computation.
- **FR-052**: Both public reads — the listing with `page` and the count — are covered by the
  platform's global limiter (setting `BACKEND_RATE_LIMIT_MAX`). This feature relies on its own
  per-request bounds: FR-040 – FR-043, FR-050 and FR-051.

**Documentation and languages**

- **FR-060**: Every storefront string this feature adds MUST exist in English and Polish.
- **FR-061**: In English and Polish: the catalog documentation MUST describe `page`, the count read,
  page drift and what page N tells search engines; the release's upgrade note MUST tell a custom
  storefront how to adopt numbered pages and that cursor pagination is unchanged.

**Module states**

- **FR-070**: With the SEO module off, page N MUST keep its self-canonical, suffix and links.
- **FR-071**: With the landing-pages module off, every page of a landing address MUST answer "not
  found", and category pages MUST behave as if it were never installed.

### Key Entities

- **Numbered listing** — FR-001. **Canonical state** — a numbered listing at the default page size.
- **Product count** — the number of products a listing shows an audience; cached five minutes, never
  data of record.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Over a fixture of category, landing and `/catalog` states (filters 0 – 2, default, name
  and price orderings, page sizes 24 and 48, both views, pages 1, 2, last and last + 1, a cursor, a
  text query; spec 220 "noindex", "index, nofollow", override and none; SEO module on and off), 100 %
  carry the status, canonical, alternates, robots and title of `contracts/listing-pages.md` §3, and
  none carries both a `noindex` and a canonical.
- **SC-002**: On the reference benchmark (research R-3, 300 000 products), at the median: page 1 of
  an unfiltered listing (`/catalog`, a category) ≤ 10 ms of database time; pages 1 – 100 of a
  160 000-product category ≤ 150 ms; its count ≤ 1 s; no numbered read or count above the 5 s limit.
- **SC-003**: With the count failing or timing out, 100 % of numbered pages render their products with
  previous and next links, and page 1 renders no later than it does today; with the count pending,
  slow or failing, 100 % of pages past the end answer HTTP status 404.
- **SC-004**: For every series of 1 – 2 000 pages and a sweep of longer series to 25 000, every page
  is reachable from page 1 through the control's links in at most 17 hops.
- **SC-005**: Over a fixture of malformed and combined `page` values, 100 % are answered as prescribed,
  each in at most one redirect of the prescribed status.
- **SC-006**: Every existing listing contract test passes unchanged.

## Assumptions

- PR #2848 (issue #2845, `f8311955ab`) reaches this feature's integration branch first, by merging
  `master` in: it is what makes `OFFSET` pages and the joined count cheap.
- Category and `/catalog` pages need spec 214, not spec 218; landing pages ship with spec 218 and do
  not hold the rest.
- Spec 220 is delivered beside this feature: the category route passes page N's head to it as S.
- Products stay in the sitemap (spec 217); numbered pages add a second path.

## Out of scope

- Numbered pages on filtered listings, under other orderings, with a price range, and on `/search`
  and `/catalog?q=` (rulings OQ-3, OQ-13).
- A store of page boundaries, background rebuilds, or reading deep pages from the nearer end
  (research R-4).
- Blog pagination; an operator setting for page size, count lifetime or link pattern.

## Rulings

Recorded 2026-12-22 (technical by the coordinator, business by the owner).

- **OQ-1 — `/catalog`**: in scope, unfiltered and without a text query (coordinator).
- **OQ-2 — past the last page**: "not found".
- **OQ-3 — other orderings and price ranges**: keep "Next".
- **OQ-4 — links**: first, last, ±1, ±2, ±10ᵏ (≤ 17 hops up to 25 000 pages, ≤ 14 links).
- **OQ-5 — alternates on page N**: none.
- **OQ-6 — canonical override and page N**: the override decides every page number.
- **OQ-7 — how page N is found**: plain `OFFSET` with a cached count, no page map. This **replaces the
  earlier premise** that every page cost about 2 s: that was the planner misestimating the
  availability condition, fixed in #2848, and the numbers in research R-3 are the new basis.
- **OQ-8 — suffix**: " – page N" / " – strona N" on the title, and on the description where there is
  one (FR-023 as amended on 2026-12-23).
- **OQ-9 — page size**: only the default page size is canonical.
- **OQ-10 — delivery**: never the API alone. Every part (contracts, catalog, storefront) goes on
  `integration/221-numbered-pagination`, cut from `integration/217-sitemap-index`, and reaches
  `master` together; landing pages ship with spec 218.
- **OQ-11 — page drift**: accepted, and documented (Edge Cases; FR-061).
- **OQ-12 — today's slow listing pages**: done first, in #2848.
- **Server error at the time limit** (coordinator): a page read that hits the 5 s limit gives the
  ordinary server error; no new error code.
- **OQ-13 — filtered listings** (owner): no page numbers; they keep "Next".
