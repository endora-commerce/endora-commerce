# Feature Specification: Stable numbered pagination with self-canonical pages for category and landing listings

**Feature Branch**: `feat/221-numbered-pagination`
**Created**: 2026-12-22 · **Revised**: 2026-12-22 (product-owner review)
**Status**: Draft — OQ-1 is closed by the issue's scope and OQ-6 is ruled; OQ-2 – OQ-5 and OQ-7 –
OQ-13 below await rulings (technical ones by the coordinator, business ones by the owner). Every FR
that depends on one names it; the recommended option is written into the FR so the spec reads as one
design, and a ruling against a recommendation changes only the FRs that cite it.
**Input**: GitHub issue #2698 ("Stable numbered pagination with self-canonical pages for category and
landing listings"). Related: #2668 → `specs/218-filter-landing-pages/` (landing pages; ruling OQ-3
kept page 2+ canonicalising to page 1 and named this issue as its follow-up; FR-012 – FR-014, FR-017,
FR-018, FR-023, FR-070 – FR-075), #2667 → `specs/217-sitemap-index/` (ruling OQ-8: no paginated
listing page in a sitemap; FR-018: bare entries), #2670 → `specs/214-category-url-keys/` (category
addresses per channel × language, the key redirect that carries the query), #2666 →
`specs/213-url-redirects/` (rule query handling), #2689 → `specs/220-page-robots-canonical/`
(per-page directives; its FR-015 and `contracts/page-head-resolution.md` take this feature's page-N
head as the state input S), `specs/171-blog-i18n-authors/` (ruling OR-5: the blog already pages by
`?page=N`, self-canonical, 404 past the last page), `specs/167-storefront-locale-path/` (language
prefix and alternates), `specs/202-product-visibility-rules/` (who sees which product on a channel).

## Context

Category listings (`/c/<key>`) and, once spec 218 ships, filter landing pages (`/c/<key>/<slug>`)
paginate with an opaque cursor: the reference storefront renders one "Next page" link carrying
`?cursor=…` (`storefront/components/Pagination.tsx`), and the cursor encodes the last product of the
previous page. A cursor is not an address a search engine can rely on: it changes whenever the
catalogue changes, and there is no page 3 to link to from page 1. So every paginated state
canonicalises to the first page (`storefront/app/(catalog)/c/[slug]/page.tsx`, citing
`specs/098-storefront-ssr-seo-a11y-suite/` FR-010/FR-012 as provenance; spec 218 ruling OQ-3), and a
product that appears only deep in a listing is reachable by a crawler only through the sitemap.
Google's current guidance is the opposite: each page of a series should be reachable through ordinary
links and declare itself canonical at a stable address.

The blog already does this (`?page=N`, self-canonical, "not found" past the last page —
`specs/171-blog-i18n-authors/` OR-5). This feature brings the same model to the two product listings
that are meant to rank — category pages and landing pages — under their default order, while keeping
the cursor for other orders, API consumers and infinite-scroll interfaces, and without making a deep
page of a 200 000-product category slower than its first page.

Measured on a synthetic catalogue of 300 000 products (research R-3, reproduced on a rebuilt
database): today's first page of a category with 168 260 visible products costs about **2 seconds**
of database time, because the statement evaluates the whole visible set before it can take the newest
24; the same is true of every cursor page, and a plain `OFFSET` changes nothing on that plan. The
design in this feature reads any page — first or last — in **1 – 4 ms** between two stored page
boundaries, and pays the 2-second evaluation once per listing state and audience every ten minutes
instead of on every view.

## User Scenarios & Testing *(mandatory)*

### User Story 1 — Every page of a category has a stable address of its own (Priority: P1)

A shop's category *Wiertarki* lists 3 000 products, 24 per page. A visitor and a crawler see numbered
pages: page 1 at `/c/wiertarki`, page 2 at `/c/wiertarki?page=2`, up to page 125. Each page names
itself as canonical, so a search engine indexes the series instead of folding it into page 1.

**Why this priority**: it is the issue; without stable addresses nothing else in this feature can
be canonical.

**Independent Test**: open a category with more than one page anonymously, follow the page links, and
read each page's status, product list and head.

**Acceptance Scenarios**:

1. **Given** the category above, **When** an anonymous visitor opens `/c/wiertarki?page=2`, **Then**
   the answer is `200`, the page lists the 25th to 48th products of the listing in its default
   order, and the result line reads "25–48".
2. **Given** the same page, **When** its head is read, **Then** the canonical is
   `/c/wiertarki?page=2` (under the language prefix the channel uses), the title is the category's
   title followed by " – page 2" (Polish: " – strona 2"), the description likewise, the robots
   directive is the one page 1 carries, and there are no language alternates.
3. **Given** page 1, **When** its head is read, **Then** it is exactly today's: canonical
   `/c/wiertarki`, language alternates and `x-default`, no suffix.
4. **Given** `/c/wiertarki?page=1`, **Then** the answer is one permanent redirect (308) to
   `/c/wiertarki`, keeping every other parameter.
5. **Given** `/c/wiertarki?page=126` (one past the last page), **Then** the answer is "not found"
   *(OQ-2)*.
6. **Given** the category has no product at all, **Then** `/c/wiertarki` answers `200` as today and
   `/c/wiertarki?page=2` answers "not found".
7. **Given** the operator's introduction content on the category, **Then** it is shown on page 1
   only; pages 2 and later show the heading and the listing without it.
8. **Given** page 3, **When** its structured data is read, **Then** its `ItemList` names the products
   of page 3 with their positions in the whole listing (49, 50, …), not 1, 2, ….
9. **Given** 2 000 of the category's products were unpublished a minute ago, **When** a visitor opens
   `/c/wiertarki?page=100`, **Then** the answer is "not found", not an empty page.

---

### User Story 2 — A crawler reaches every page in a few hops (Priority: P1)

A category with 7 000 pages must not need 3 500 "next" clicks to reach its middle. The pagination
control links the first and last pages, the neighbours of the current page, and pages at distances of
10, 100, 1 000 … from it, so any page is a few hops from page 1.

**Why this priority**: self-canonical pages that no link reaches are no better than today; reaching
deep products through listing pages is the purpose of the issue.

**Independent Test**: render the control for a sweep of series lengths up to 20 000 pages and walk
the links from page 1 breadth-first; count the hops to every page.

**Acceptance Scenarios**:

1. **Given** page 1 of 7 011, **Then** the control links pages 2, 3, 11, 101, 1 001 and 7 011, each a
   plain link (`<a href>`) a crawler can follow without running script, and marks page 1 as current
   without linking it *(OQ-4)*.
2. **Given** page 500 of 7 011, **Then** it links 1, 400, 490, 498, 499, 501, 502, 510, 600, 1 500 and
   7 011, plus "previous" (499) and "next" (501).
3. **Given** any series of up to 25 000 pages, **Then** every page is reachable from page 1 in at most
   17 hops (research R-7).
4. **Given** a link to page 1, **Then** it points at the address without `page`, never at `?page=1`.
5. **Given** the visitor changes a filter, the sort or the page size, **Then** the resulting link has
   no `page` (the new listing starts at its first page); changing the view (grid or list) keeps it.

---

### User Story 3 — Landing pages paginate the same way (Priority: P1)

A landing page *Wiertarki Bosch* at `/c/wiertarki/bosch` with 300 products has pages
`/c/wiertarki/bosch?page=2` … `?page=13`, each self-canonical, with the same rules as a category.

**Why this priority**: landing pages exist to rank (spec 218); their deep products need the same path.

**Independent Test**: with spec 218 delivered, create a landing page with more than one page of
products and read its pages as in User Story 1.

**Acceptance Scenarios**:

1. **Given** the landing page above, **When** `/c/wiertarki/bosch?page=2` is opened, **Then** it lists
   the products the category listing would list on its page 2 with *Brand = Bosch* selected, and its
   canonical is `/c/wiertarki/bosch?page=2` — amending spec 218 FR-012 and FR-018 (FR-026).
2. **Given** `/c/wiertarki?filter[attr.brand]=bosch&page=3`, **Then** the answer is spec 218's one
   permanent redirect to the landing address, carrying `page=3` — `/c/wiertarki/bosch?page=3` — never
   two hops.
3. **Given** the landing page's introduction and footer content, **Then** both are shown on page 1
   only.
4. **Given** a landing page version whose listing is empty (spec 218 FR-023), **Then** page 1 keeps
   that FR's head and `?page=2` answers "not found".
5. **Given** a landing slug of another language with `?page=01`, **Then** the answer is one
   **temporary** redirect (spec 218 FR-013's status) to the slug of the requested language with
   `page=1` removed.

---

### User Story 4 — Which states are canonical, and which are not (Priority: P1)

Only the plain series — no filter beyond a landing page's own, the default order, the default page
size — is a set of self-canonical pages. Every other state keeps today's rule, so the facet space does
not become indexable through page numbers.

**Why this priority**: without it, `?limit=48&page=40` and `?filter…&page=7` would each claim to be a
page of their own, which is the duplicate explosion spec 218 was written to contain.

**Independent Test**: render the head of a fixture of states (sort, page size, view, filters, page,
cursor; listing policy on and off; spec 220 directives on and off) and compare it with the decision
table in `contracts/listing-pages.md` §3.

**Acceptance Scenarios**:

1. **Given** `/c/wiertarki?page=4&view=list`, **Then** the canonical is `/c/wiertarki?page=4` (the
   view changes the layout, not which products are on the page).
2. **Given** `/c/wiertarki?sort=-createdAt&page=4`, **Then** the canonical is `/c/wiertarki?page=4`
   (the same order as the default); **given** `?limit=48&page=4`, **Then** it is `/c/wiertarki`, as
   every page-size state is today (spec 218 FR-017).
3. **Given** a category state with one active filter value on page 4, **Then** the canonical is
   `/c/wiertarki`, as today *(OQ-13)*.
4. **Given** the SEO module's "Do not index filtered listings" applies (two or more filter values, spec
   218 FR-070), **Then** every page of that state is `noindex, follow` with no canonical and no
   alternates, as page 1 is (spec 218 FR-071).
5. **Given** the category's own page-level robots directive is "noindex" (spec 220), **Then** every
   page of every state is `noindex` with no canonical and no alternates; **given** it is "index,
   nofollow", **Then** every page carries `nofollow` beside its own canonical.
6. **Given** the category has an active canonical override pointing at category B (spec 220), **Then**
   every page of every state below the filter threshold — page 1 and page N alike — carries B's bare
   address as its canonical and no alternates *(ruling OQ-6)*.
7. **Given** the channel's default robots forbids indexing, **Then** every page carries the channel's
   directive, as today (`specs/144-seo-search-engine-robots/`).
8. **Given** a paginated address of any kind, **Then** it is never listed in a sitemap (spec 217 ruling
   OQ-8 for the blog, extended here to product listings).

---

### User Story 5 — Infinite scroll and API consumers keep their cursor (Priority: P1)

A custom storefront that scrolls through a category with `?cursor=…`, and an integration that walks
the catalogue with the cursor, keep working unchanged; a consumer that wants numbered pages asks for
`page` and is told how many pages there are.

**Why this priority**: the published listing contract has consumers; the change must be additive.

**Independent Test**: run the existing listing contract tests unchanged; then ask for `page=3` and
read the page information and the continuation cursor.

**Acceptance Scenarios**:

1. **Given** a request without `page`, **Then** the listing's answer is exactly today's, field for
   field.
2. **Given** `page=3&limit=24`, **Then** the answer lists page 3 and tells the page, the page size, the
   number of pages and the number of products, and its cursor continues after page 3, so an interface
   can switch to scrolling from there.
3. **Given** `page` together with `cursor`, a text query, a list of ids, a change-since date, a name or
   price ordering or a price range, **Then** the request is refused with "validation failed" naming
   `page`; **given** `page` with a `limit` other than 24, 48 or 96, **Then** it is refused naming
   `limit` *(OQ-3)*.
4. **Given** `page` beyond the last page, **Then** the answer is an empty list with the page
   information (the number of pages tells the caller where the series ends), not an error.
5. **Given** an old reference-storefront address carrying `?cursor=…`, **Then** it is still served as
   today, with its canonical at the first page.

---

### User Story 6 — Sorting by name or by price keeps "Next" (Priority: P2)

A buyer sorts a category by name or by price. Numbered pages exist for the default order only: price
orders are the buyer's own and read in budgeted chunks from another module's price surface, and a
name-ordered page is not cheaper to find by number than by cursor (research R-5). The listing keeps
its cursor and its "Next page" link under those orderings and under a price range *(OQ-3)*.

**Why this priority**: it bounds the feature to what can be served at a bounded cost; these states are
never canonical.

**Acceptance Scenarios**:

1. **Given** `/c/wiertarki?sort=price` or `?sort=name`, **Then** the listing shows "Next page"
   (cursor), not page numbers.
2. **Given** `/c/wiertarki?sort=price&page=3`, **Then** the answer is one temporary redirect (307) to
   `/c/wiertarki?sort=price`.

---

### Edge Cases

- **Products added or removed after the page boundaries were computed** — each product is on exactly
  one page; a page may hold a few more or fewer products than the page size until the boundaries are
  recomputed (at most ten minutes, FR-051). A page that would overflow or come back empty is answered
  from boundaries recomputed for it (FR-052; US1-9). A newest-first listing still moves every product
  down by one position for each new product once boundaries are recomputed *(OQ-11)*.
- **A page whose boundary product was deleted** — boundaries are sort-key values, not rows; the page
  still reads correctly.
- **Different visitors, different pages** — a signed-in buyer whose organisation may see restricted
  products has its own page boundaries and count; the addresses are the same, the anonymous series is
  what a crawler sees, and whether page N exists is decided by the listing as the requesting visitor
  sees it (FR-003, FR-013).
- **Another language has fewer pages** — language-specific status (`specs/163-product-data-scopes/`)
  can make the English series shorter than the Polish one; page N carries no language alternates, so
  no page names an address that may not exist (FR-022, OQ-5).
- **A category key changes** (spec 214) — the current-key redirect carries `page`; a former-key
  redirect through URL redirects follows that rule's query handling (spec 213 FR-011: "ignore" by
  default drops it, landing on page 1 — one hop, still a page).
- **A listing with more than 25 000 pages** (600 000 products at 24) — pages stop at 25 000; the
  products after it are reachable through the last page's continuation cursor and the sitemap (FR-040).
- **Many cold listing states at once** (a crawler entering many filter combinations) — boundary
  computations are shared and limited per process; past the limit page 1 opens as it does today, with
  "Next page", and a deeper page is asked to retry later rather than queue without bound (FR-054).
- **The listing's search backend set to the search index** (`CATALOG_SEARCH_BACKEND=meilisearch`) —
  numbered pages are always read from the database (FR-044); the index's documented 1 000-hit ceiling
  (`SEARCH_MATCHING_IDS_MAX`, `packages/contracts/src/search.ts`) does not apply to them.
- **A crawler requests `?page=02`, `?page=`, `?page=0`, `?page=-1`, `?page=abc`, `?page=2&page=3`** —
  see FR-002 and FR-003.
- **SEO module off** — the self-canonical rule, the suffix and the links are the storefront's own and
  stay; spec 218's threshold and spec 220's directives are withdrawn as those specs say (FR-070).
- **Landing-pages module off** — landing addresses, every page of them, answer "not found" (spec 218
  ruling OQ-9).

## Requirements *(mandatory)*

### Functional Requirements

**Addresses (storefront)**

- **FR-001**: Page N ≥ 2 of a category listing and of a landing-page listing MUST be addressed by the
  listing's address with the query parameter `page=N` (decimal, no leading zero); page 1 MUST be the
  address without `page` *(research R-1: query parameter, not a path segment)*.
- **FR-002**: The storefront MUST normalise `page` with **one** redirect that keeps every other
  parameter: `page=1` and an empty `page` → without `page`; leading zeros → the same number without
  them; `page` with `cursor` → without `cursor` — each **permanent** (308), as they only respell an
  address; `page` in a state that has no page numbers (FR-012: a name or price ordering, a price
  bound) → without `page`, **temporary** (307), because it follows a rule rulings may change *(OQ-3,
  OQ-13)*.
- **FR-003**: The storefront MUST answer "not found" for: page N ≥ 2 that the listing's answer **for
  the requesting visitor** places past its last page or answers with no product — never decided by the
  page head or by a figure computed for another visitor *(OQ-2)*; a `page` that is not a positive
  decimal integer (zero, negative, fractional, signed, non-numeric); a `page` above the platform's
  maximum (FR-040); and a repeated `page` parameter.
- **FR-004**: The `page` normalisation MUST be decided from the query before the listing's key is
  resolved, and a redirect the storefront already answers for the same request — spec 214's key
  redirect, spec 218 FR-013 and FR-014 — MUST carry the normalised query in the same hop; that one
  redirect is temporary when any part of it is (spec 214's key of another language, spec 218 FR-013's
  slug of another language, FR-002's state rows), otherwise permanent. No request MUST take two
  redirects because of this feature.
- **FR-005**: An address carrying `cursor` and no `page` MUST be served as today, with today's head.

**Listing content**

- **FR-010**: Page N MUST list the products that follow the products of pages 1 … N − 1 in the
  listing's order, for the requesting visitor, with every visibility and pricing rule the listing
  applies today; every product of the listing MUST appear on exactly one page of the series computed
  at one time.
- **FR-011**: Page N MUST hold the page size of products (24 by default in the reference storefront)
  except the last, and except within the drift bounded by FR-051 – FR-052.
- **FR-012**: Numbered pages MUST be available under the **default ordering** only — no `sort`,
  `sort=relevance` or `sort=-createdAt`, which are one order (newest first) — with any page size of
  FR-040 and any filter except a price bound *(OQ-13)*; under a name or price ordering or with a price
  bound the listing MUST keep "Next page" by cursor *(OQ-3)*.
- **FR-013**: Page boundaries and totals MUST be computed per audience — anonymous, signed in without
  an organisation, and per organisation — and MUST never be served to another audience.
- **FR-014**: The category's introduction content, and a landing page's introduction and footer
  content, MUST be shown on page 1 only; the heading MUST be the same on every page.
- **FR-015**: The page's `ItemList` structured data MUST give each product its position in the whole
  listing, and the result line MUST show the page's range of positions ("25–48").

**Page head**

- **FR-020**: Page N ≥ 2 of a **canonical state** — a category with no active filter value, or a
  landing page with no filter value beyond its own; the default ordering (FR-012); the default page
  size; any view — MUST have as its own canonical `<listing address>?page=N` under the request's
  language prefix, and nothing else in its query.
- **FR-021**: Page N ≥ 2 of any other state MUST have as its own canonical the one page 1 of that state
  has: the bare listing address (spec 218 FR-017, FR-018).
- **FR-022**: Page N ≥ 2 MUST have no language alternates and no `x-default` of its own, whatever the
  state *(OQ-5)*. Page 1 keeps its alternates as today.
- **FR-023**: Page N ≥ 2 MUST carry its title followed by the localised suffix " – page N" (Polish
  " – strona N"), and its meta description followed by the same suffix when it has one, after any SEO
  override of either has been applied; its social-preview title and description MUST equal them
  *(OQ-8)*.
- **FR-024**: Page N's robots, canonical and alternates MUST be spec 220's `resolvePageHead` with page
  N's own head of FR-020 – FR-022 as the state input S, spec 218's listing policy as F, an empty
  landing version as E, and — on a category — the category's page-level directives P and C; the
  channel's default robots stays on top as today. So every page carries a category's `nofollow`, and a
  `noindex` never sits beside a canonical. Until spec 220 is delivered, P and C are absent; until spec
  218 is, F and E are.
- **FR-025** *(ruling OQ-6)*: A category's `noindex` or active canonical override MUST decide for
  every page number of every state: `noindex` → no canonical and no alternates; active override → the
  target's bare address and no alternates (spec 220 FR-015 and `contracts/page-head-resolution.md`
  §3a). Landing pages have no P or C (spec 220 §3c): the category's directives do not reach them.
- **FR-026**: For page N ≥ 2 of a canonical state, this feature supersedes the rule that every
  pagination state canonicalises to the bare listing address — `specs/098-storefront-ssr-seo-a11y-suite/`
  FR-010/FR-012 (provenance) and spec 218 ruling OQ-3 — and amends spec 218 FR-012 and FR-018, which
  keep holding for page 1 and for every other state; spec 218's spec MUST carry a pointer to this
  amendment.
- **FR-027**: No sitemap MUST list an address carrying `page` (spec 217 FR-018: bare entries; ruling
  OQ-8).

**Links**

- **FR-030**: The pagination control MUST render, as plain links reachable without script: previous
  and next (with `rel="prev"` / `rel="next"`); page 1 and the last page; the pages at distance 1 and 2
  from the current one; and the pages at distance 10, 100, 1 000, … from it that exist *(OQ-4)*. It MUST
  mark the current page (`aria-current="page"`) without linking it, show a gap between non-consecutive
  numbers, and render nothing for a single-page listing.
- **FR-031**: Every link the control renders MUST be the listing's own address for that page under
  FR-001, carrying the state's other parameters except `cursor`.
- **FR-032**: Links that change a filter, the ordering or the page size MUST drop `page`; links that
  change only the view MUST keep it.

**Listing API (`@endora-commerce/contracts`, catalog module)**

- **FR-040**: The storefront product listing MUST accept an optional `page` (integer, 1 to a published
  maximum of 25 000, which is also the most boundaries one series keeps); with `page`, `limit` MUST be
  24, 48 or 96 (absent = 24). Without `page`, the request and the answer MUST be exactly today's.
- **FR-041**: With `page`, except where FR-054 answers page 1 without it, the answer MUST add page information — page, page size, number of pages,
  number of products — and its cursor MUST continue after the page's last product; `hasMore` MUST be
  true exactly when a later product exists.
- **FR-042**: `page` together with `cursor`, `q`, `ids`, `changedSince`, a name or price ordering or a
  price bound MUST be refused `400 VALIDATION_FAILED` with the detail naming `page`; a `page` that is
  not an integer in range likewise; `page` with another `limit` MUST be refused naming `limit`.
- **FR-043**: `page` above the last page MUST answer `200` with no product and the page information.
- **FR-044**: A request with `page` MUST be answered from the database whatever the listing's search
  backend configuration, as requests with `ids`, `changedSince` or a price control are today.
- **FR-045**: The contract change MUST be additive (an optional request member and an optional answer
  member) and MUST carry a changeset for each published package it touches.

**Performance and freshness**

- **FR-050**: Reading page N of a default-order listing MUST cost the same order of time for every N
  once the listing's page boundaries are known (SC-002).
- **FR-051**: A listing state's page boundaries and totals MUST be recomputed at most ten minutes after
  they were computed, on the next request for that state; requests in the meantime MUST be served with
  the previous boundaries rather than wait.
- **FR-052**: A page N that would hold more than twice the page size, that comes back empty for N ≥ 2,
  or that lies past the stored last page MUST be answered from boundaries recomputed for it — at most
  once per listing state and audience per minute, so that no stream of requests forces recomputation.
- **FR-053**: Losing the cache that holds page boundaries MUST degrade to boundaries computed or kept
  by the serving process, never to an error or a wrong page.
- **FR-054**: Concurrent requests for one listing state MUST share one computation of its boundaries;
  each process MUST bound how many it runs at once and how long a request waits for one. Past that
  bound page 1 MUST be answered as a request without `page` is today (its products and a cursor, no
  page information), so no listing that opens today stops opening; page N ≥ 2 MUST be answered "retry
  later". The cache MUST stay within a stated memory budget, because it shares Redis with the job
  queues.

**Documentation and languages**

- **FR-060**: Every storefront string this feature adds (the suffix, the control's labels and its
  accessible names) MUST exist in English and Polish.
- **FR-061**: In English and Polish: the catalog module's documentation MUST describe `page` and the
  page information, and what page N tells search engines; the operations documentation MUST state the
  boundary cache's Redis memory budget; the release's upgrade note MUST tell a custom storefront what
  to change to adopt numbered pages (addresses, head, links, redirects, sitemap) and that cursor
  pagination is unchanged.

**Module states**

- **FR-070**: With the SEO module off, page N MUST keep its self-canonical, its suffix and its links
  (they are the storefront's); spec 218's threshold and spec 220's directives are withdrawn as those
  specs prescribe.
- **FR-071**: With the landing-pages module off or not installed, every page of a landing address MUST
  answer "not found", and category pages MUST behave as if it were never installed (spec 218 SC-004).

### Key Entities

- **Listing state** — a listing's address (category or landing page) with its ordering, page size and
  filters; the view is not part of it.
- **Canonical state** — a listing state with no filter beyond a landing page's own, the default
  ordering and the default page size.
- **Page map** — for one default-order listing state, one sales channel, one language and one
  audience: the position where each page ends, the number of products and when it was computed.
  Derived, held in the cache, never stored as data of record.

## Success Criteria *(mandatory)*

### Measurable Outcomes

- **SC-001**: Over a fixture of category and landing states (0 – 3 filter values; default, name and
  price orderings; page sizes 24 and 48; both views; pages 1, 2, last and last + 1; a cursor; listing
  policy on and off; spec 220 "noindex", "index, nofollow", canonical override and none; SEO module on
  and off), 100 % of answers carry the status, canonical, alternates, robots and title of
  `contracts/listing-pages.md` §3, and none carries both a `noindex` and a canonical.
- **SC-002**: On the reference benchmark (`research.md` R-3: 300 000 products, a category with 168 260
  visible products), reading any page of the default ordering with known boundaries costs at most
  20 ms of database time at the median (measured 1 – 4 ms), and computing a listing state's boundaries
  at most 5 s (measured 1.8 – 2.8 s over two runs).
- **SC-003**: With a 1 000-product category whose boundaries were computed, after 10 products are
  added and 10 removed, every product the listing holds appears on exactly one page and no page holds
  more than twice the page size; after 500 are unpublished, no page N ≥ 2 within the new count answers
  empty and none past it answers `200`.
- **SC-004**: For every series of 1 – 2 000 pages, and for a sweep of longer series up to 25 000 pages
  (every 53rd length, every length within 10 of 10 000 and of 20 000, and 25 000), every page is
  reachable from page 1 through the control's links in at most 17 hops.
- **SC-005**: Over a fixture of malformed and combined `page` values (FR-002 – FR-004), 100 % are
  answered as prescribed, each in at most one redirect of the prescribed status.
- **SC-006**: Every existing listing contract test passes unchanged, and an answer without `page` is
  identical to the answer before this feature.

## Assumptions

- The reference storefront's default page size stays 24, with 48 and 96 offered (`CatalogToolbar`).
- Category pages need spec 214 (key resolution and its query-carrying redirect), not spec 218: until
  spec 218 ships, F and E are absent and User Story 3 does not apply; landing pages ship with spec
  218 (`plan.md` § Delivery).
- Spec 220's resolver takes this feature's page-N head as its state input S; spec 220 is delivered
  after this feature's category pages, so spec 220 wires it (`plan.md` § Delivery).
- Search engines treat a page-N canonical to itself, without alternates, as a page of a series
  (Google's guidance since 2019 no longer uses `rel="prev"`/`rel="next"`; they are kept as harmless
  hints).
- Products are in the channel's sitemap (spec 217) whatever this feature does; numbered pages add a
  second path, they do not replace it.

## Out of scope

- `/catalog` and `/search` (OQ-1, closed): the issue names category and landing listings; they keep
  cursor pagination and their current heads (spec 218 FR-070, FR-075; spec 217 ruling OQ-13).
- Numbered pages under a name or price ordering or a price range *(OQ-3)*.
- A "previous page" link for cursor pagination.
- Changing the cost of today's cursor pages (research R-3 records the finding; follow-up).
- The search index's documented 1 000-hit ceiling for cursor listings served from the index
  (research R-6).
- Blog pagination (already numbered, `specs/171-blog-i18n-authors/`).
- An operator setting for page size, the boundary lifetime, the memory budget or the link pattern.

## Open questions

Each question lists its options, the recommendation already written into the FRs, and whether the
coordinator (technical) or the owner (business) rules it.

- **OQ-1 — Is `/catalog` in scope?** *(business)* — **Closed**: out of scope by the issue's own scope
  (category and landing listings); see *Out of scope*. A later issue can reuse this feature's parts.
- **OQ-2 — A page past the last one** *(technical)*. (a) **"Not found"**; (b) a temporary redirect to
  the last page; (c) a permanent one. **Recommendation: (a).** It is the blog's answer
  (`specs/171-blog-i18n-authors/` OR-5) and the honest one: a vanished page drops out of the index,
  where a redirect would fold many former addresses onto one moving target and is read by search
  engines as a soft "not found" anyway.
- **OQ-3 — Orderings other than the default** *(business; revised: now covers name as well as
  price)*. (a) **Keep "Next page" by cursor under name and price orderings and price ranges**; (b)
  numbered pages there too. **Recommendation: (a).** A price page is the viewer's own and is read
  from `price_lists`' surface in budgeted chunks, so page N costs N round trips (research R-5); a
  name-ordered page read between boundaries costs what a cursor page costs (~3 s, R-3), so a page map
  buys nothing there. Neither state is ever canonical. The visible effect: a buyer who sorts by name
  or price sees "Next" instead of numbers.
- **OQ-4 — Which pages the control links** *(technical)*. (a) **First, last, ±1, ±2, ±10, ±100, …**:
  at most 14 links on a page, every page within 17 hops up to 25 000 pages; (b) a window of ±2 with first
  and last: 6 links, but the middle of a 7 000-page series is 1 753 hops away; (c) a 1-2-5 ladder:
  8 hops, but up to 28 links. **Recommendation: (a)** (measured, research R-7).
- **OQ-5 — Language alternates on page N** *(technical)*. (a) **None**; (b) the same page number in
  each language; (c) page 1 of each language (the blog's current behaviour). **Recommendation: (a).** A
  language can hold fewer products, so page N in another language may not exist or hold other
  products — (b) would name addresses that answer "not found" or are not equivalent; (c) names
  non-equivalent pages. Page 1 carries the alternates the series needs.
- **OQ-6 — A category's canonical override and page N** — **Ruled** (coordinator, 2026-12-22): every
  page number of a listing canonicalised elsewhere points at the target's bare address (FR-025). The
  `noindex` half applies to every page as well.
- **OQ-7 — How page N is found** *(technical)*. (a) **A page map** of stored boundaries; (b) `OFFSET`
  over today's statement plus a cached count — no worse than today (every cursor page already costs
  ~2 s) but no better; (c) a page cap. **Recommendation: (a)** (research R-3 – R-4): the count needed
  for the last page already costs the full pass, and keeping the boundaries it yields makes every page
  1 – 4 ms instead of ~2 s; (c) leaves deep products unreachable through listings, which is the issue.
- **OQ-8 — The suffix** *(business)*. (a) **" – page N" / " – strona N" on the title and the meta
  description**; (b) the title only; (c) another wording ("Page N of M | …"). **Recommendation: (a)**:
  it removes duplicate titles and descriptions across the series with the shortest text; "of M" would
  change every page's title whenever the count changes.
- **OQ-9 — Page size and canonical states** *(technical)*. (a) **Only the default page size is
  canonical**; (b) every page size, each its own series. **Recommendation: (a)**: three page sizes
  would be three overlapping indexable series of the same products.
- **OQ-10 — Delivery** *(technical; revised)*. (a) **Contracts, catalog and the control to `master`
  now; category pages on spec 217's integration branch (which carries 214) ahead of spec 220; landing
  pages on spec 218's integration branch**; (b) everything after 214, 217, 218 and 220 reach `master`.
  **Recommendation: (a)** — `plan.md` § Delivery gives the collision analysis and who rebases.
- **OQ-11 — Page membership in a newest-first listing** *(business)*. (a) **Accept** that each new
  product moves every later product down one position (pages change content, addresses stay); (b)
  number pages in ascending creation order so only the last page changes. **Recommendation: (a)**:
  the default order is the shop's and what visitors expect; (b) would make page 1 the oldest products.
- **OQ-12 — Today's 2-second cursor pages** *(technical; revised)*. Today's cursor pages of a large
  category cost about 2 s each (research R-3). (a) **File as a separate issue**; (b) fix here.
  **Recommendation: (a)**: not needed for numbered pages, and the reference storefront's category
  pages leave that path with this feature. (The search index's 1 000-hit ceiling, part of this question
  before, is a documented limit — `packages/contracts/src/search.ts` — not a finding.)
- **OQ-13 — Numbers on filtered states of the default order** *(new; business)*. (a) **Yes**: a
  filtered or 48/96-per-page state of the default order shows numbered pages too (canonical to the
  bare listing, FR-021); (b) only the canonical series is numbered; every other state keeps "Next".
  **Recommendation: (a)**: one control for shoppers whatever they filter, and no state is slower than
  today — a cold state costs one boundary computation, about one of today's cursor pages, after which
  its pages cost milliseconds. (b) caches the fewest states (one per listing and audience) and
  shrinks FR-054's load to the canonical series; choose it if the memory budget proves tight.
