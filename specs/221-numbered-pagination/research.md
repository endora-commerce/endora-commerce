# Research: Stable numbered pagination with self-canonical pages

**Feature**: `specs/221-numbered-pagination/` · **Date**: 2026-12-22, revised 2026-12-22
**Measured against**: `origin/master` `370d2c84a3`; PR #2848 (`feat/2845-listing-availability-plan`,
`f8311955ab`, `packages/modules/catalog/src/backend/services/product-availability.sql.ts`);
`origin/integration/217-sitemap-index` `8a71e7ad82` (carries spec 214); spec 218 on `master`;
`specs/220-page-robots-canonical/` as revised.

Each decision: decision → rationale → alternatives rejected. Rulings are spec.md § *Rulings*.

**What changed in this revision.** The first version measured every listing page at about 2 s and
built a store of page boundaries ("page map") to avoid paying that per page. The 2 seconds were the
planner misestimating the availability condition (issue #2845); PR #2848 (`f8311955ab`, whose joined
form now also serves the filter counts) fixes it, and with the fix a
plain `OFFSET` is cheap where pages are read and a count is cheap in its joined form. The page map, its
background rebuilds, locks, fallbacks and memory budget are withdrawn (ruling OQ-7), together with the
fixed page sizes and the 25 000-boundary cap they needed; the 25 000 maximum page number stays, as
input validation only.

---

## R-1 — `?page=N`, not a path segment

**Decision**: page N ≥ 2 is `<listing address>?page=N`; page 1 has no `page`.

**Rationale**: spec 218 owns the second path segment (`/c/<key>/<slug>`), so `/c/<key>/2` would collide
with a landing slug; spec 214's key redirect already carries the query (`categoryForKey`,
`resolution.ts`) and its path guard admits one segment; the blog already uses `?page=N`
(`storefront/app/blog/[[...slug]]/page.tsx`); search engines treat both the same.

**Alternatives rejected**: `/c/<key>/page/N` (collisions, two route shapes); `?p=N`; `#page=N`.

---

## R-2 — Which pages are numbered, which are canonical, and their head

**Decision**: numbered = unfiltered category, landing page with only its own filters, `/catalog`
without filters or `q`; default ordering (absent, `relevance`, `-createdAt` — one order); no price
bound (ruling OQ-13: filtered listings keep "Next"). Canonical = numbered at the default page size.
Page N ≥ 2 of a canonical state: self-canonical, no alternates, " – page N" suffix; at 48 or 96 per
page: canonical to the bare listing. Robots, canonical and alternates come from spec 220's
`resolvePageHead` with page N's head as S. Introductions on page 1 only.

**Rationale**: *view* changes layout, not products; *page size* would publish three overlapping series
(OQ-9). *No hreflang on page N* (OQ-5): availability is per channel × language
(`specs/163-product-data-scopes/`), so page 7 in another language may not exist or hold other
products. *Suffix* (OQ-8): removes duplicate titles across a series; applied after SEO overrides.
*Override on every page* (OQ-6): an override says "this listing duplicates that one"; leaving pages
2 … N self-canonical would keep an indexable series under a page declared a duplicate. *Filtered
listings* (OQ-13, owner): the facet space stays out of numbered addresses entirely.

**Alternatives rejected**: page N canonical to page 1 (today; the issue); `noindex, follow` on page N;
every sort and page size self-canonical; hreflang to page N or page 1 of other languages; "Page N of
M" (changes every title when the count changes).

---

## R-3 — Cost (the measurement)

**Where**: the shared development container, PostgreSQL 16, synthetic 300 000-product catalogue with
the real tables, constraints and indexes (database `spec221_query`, read only for this revision);
availability in PR #2848's forms; `EXPLAIN ANALYZE` database time, warm, median of 3. Scripts
`v.py`, `m.py`, `cj.py` (the run behind #2848) and `rev.py`, `al.py` (this revision's additions), kept
beside the bench outside the repository.

| Listing (visible products) | Count, joined | Count, filter form | `OFFSET` page 1 / 10 / 50 / 100 / 250 / 500 / 1 000 | Last page |
| --- | ---: | ---: | --- | ---: |
| `/catalog` (239 064) | 355 | 1 795 – 2 305 | 0.8 / 2.8 / 10.5 / 17 / 78 / 148 / 585 | 2 179 |
| category (159 804) | 415 | 1 416 – 1 655 | 1.0 / 4.8 / 18.5 / 69 – 94 / 153 / 610 / 663 | 1 621 |
| category (1 968) | 25 – 30 | — | ~20 every page | ~20 |
| the 160k category + a brand filter, a landing page | 1 281 | — | 4.2 / 34 / 192 / 383 (it has no page 250) | 1 322 (`rev.py`: 4 285 products, 179 pages) |

Cursor page 1 000: 9.6 ms. The first three rows and the landing count are the run behind #2848
(`v.py`, `m.py`, `cj.py`); the rest are this revision's (`rev.py`, `al.py`). Deeper `OFFSET` reads (this revision, `rev.py`): `/catalog` at 25 / 50 /
75 % of its 9 961 pages: 691 / 970 / 1 667 ms; the 160k category at 25 / 50 / 75 %: 938 / 1 616 /
1 506 ms. The set of organisations named on any allow-list of the channel (`al.py`): 38 ms.

**What the numbers say**:

1. **Page 1 and shallow pages are cheap** (≤ 20 ms to page 50, ≤ 100 ms to page 100) — where visitors
   are. The filter form is right for them; a count must use the joined form (4 – 5 × cheaper).
2. **`OFFSET` grows with depth**: about 0.6 s at page 1 000 and 1.6 – 2.2 s at the end of the two
   largest listings. Only crawlers and deep links reach there.
3. **The landing count is the dearest count** (1.3 s): the attribute condition is evaluated for the
   whole category. Cached for five minutes, it is paid at most once per process per landing page per
   audience per five minutes.
4. **The old premise is gone**: today's first page is no longer 2 s, so there is nothing a stored
   boundary map could save on the pages visitors read.

**Limits**: synthetic uniform data on a shared host; real statistics can change plans. The bound on
the worst case is therefore a time limit (R-4), not a claim about plans.

---

## R-4 — `OFFSET` with a cached count, and what bounds them (OQ-7)

**Decision**: page N is the listing statement with `offset (N − 1) × size`; the number of pages comes
from a separate count read, cached five minutes per listing × channel × language × audience, shared by
concurrent requests in a process. Both statements run under `statement_timeout` 5 s. No page map, no
background work, no stored boundaries.

**What bounds what, and what a visitor gets when it is hit** — the least that suffices:

| Cost | Bound | When hit |
| --- | --- | --- |
| Deep page read (≤ 2.2 s measured) | 5 s statement limit; the storefront Data Cache (60 s per anonymous URL) absorbs repeats | the ordinary server error, as any failed listing read today (ruling: no new code); crawlers retry later |
| Count (≤ 1.3 s measured) | 5 s statement limit; five-minute cache; one computation per process per key | `totalItems: null`; the page renders its products with previous/next only (FR-033) |
| Page 1 | never waits for the count (parallel read, control in a `Suspense` boundary) | — |
| Far pages past the end | a count cached for the audience short-circuits them without a product read; with none cached they are read as usual | 404 (storefront) / empty answer (API); a listing that has just grown past a stale count answers its new last page as past the end for at most five minutes |
| Huge offsets | `PRODUCT_LIST_MAX_PAGE` (25 000) × `limit` ≤ 96 ⇒ offset < 2.4 million rows | 404 above the maximum; `400 VALIDATION_FAILED` naming `limit` above 96 |
| A count that cannot finish | remembered as unknown for 60 s | `null` without a new attempt for a minute |
| Request rate | the platform's global per-client limiter (`packages/platform/src/http/server.ts` 205 – 209, 1 000/min default, `BACKEND_RATE_LIMIT_MAX`) | `429 RATE_LIMITED`; through the reference storefront it is one shared ceiling (visitor addresses are not forwarded), so the per-request bounds above are what hold |

A depth limit is not used: it would hide the deep products the issue is about, and the measured worst
case is under the time limit. A cross-process lock is not used: a cold count costs at most one
computation per process, each ≤ 1.3 s. The streamed control is still in the server's HTML response
(React streams the suspended part later in the same document), so a crawler that does not run script
still receives the links.

**Page drift (OQ-11)**: pages are cut by position at read time. A product added or removed between a
visitor's reads of page N and page N + 1 shifts the later pages by one, so one product can appear twice
or be skipped across those two reads; a stale count can misplace the last-page link for up to five
minutes, and a page past the real end answers "not found". Documented for operators and custom
storefronts (T027).

**Alternatives rejected**:

- *The page map of the first version* — built on the 2-second premise (R-3 point 4); its machinery
  (locks, rebuilds, budget, fallback) costs more than it saves now.
- *Read deep pages from the nearer end* (ascending order, offset from the end): measured to make the
  last page 1 – 3 ms and the worst page the middle one (≈ 1.0 s `/catalog`, 1.3 s for the 160k
  category); not needed under the 5 s limit, and it ties every second-half page to an exact count.
  A follow-up if deep-page load shows in production.
- *A depth limit* — hides deep products. *No time limit* — leaves the worst case to future data.
- *Count in the page answer* — page 1 would wait for the count.

---

## R-5 — Other orders, price ranges and filters keep the cursor (OQ-3, OQ-13)

Price orders are read in budgeted chunks through `ListingPriceOrderPort` (`#listByViewerPrice`), so a
position is not addressable without walking every earlier chunk; name orders are never canonical;
filtered listings are excluded by the owner's ruling. All keep "Next" by cursor; `page` there is a
307 on the storefront and a 400 on the API.

---

## R-6 — The search index is not used

`page` and the count are read from the database (FR-044), joining `ids`, `changedSince` and the price
controls in `useMeili`'s exclusions (`routes.public.ts`). The index's 1 000-hit ceiling is documented
(`SEARCH_MATCHING_IDS_MAX`, `packages/contracts/src/search.ts`) and does not apply.

---

## R-7 — Which pages the control links (OQ-4)

**Decision**: previous, next, first, last, current ± 1, ± 2, ± 10ᵏ inside the series.

**Measurement** (breadth-first walk from page 1; `hops.py`, `sweep.py`): every length 1 – 2 000 needs
at most 13 hops; a sweep to 25 000 (every 53rd length, every length within 10 of 10 000 and 20 000)
at most 17 (worst at 11 011 pages), at most 14 links on a page. A window of ± 2 needs 1 753 hops at
7 011 pages; a 1-2-5 ladder 8 hops but up to 28 links.

---

## R-8 — Normalising `page`, past the end (OQ-2)

One redirect, decided from the query before the key is resolved and merged with spec 214's and spec
218's: 308 for respellings (`page=1`, empty, leading zeros, with `cursor`); 307 for `page` on a listing
without numbers (it follows a scope rule that may widen); temporary when any merged part is (214's
other-language key 307, 218 FR-013's other-language slug). "Not found" for junk, above 25 000, repeated,
and for N ≥ 2 whose read for the requesting visitor is empty — decided in the page body, because an
organisation on an allow-list can have a longer series than the anonymous one. Past the end is the
blog's answer; a redirect to the last page would fold many addresses onto a moving target.

---

## R-9 — Count caching and audience

**Decision**: Redis, `EX 300`, key over channel, language, audience, category subtree and landing
filters; no invalidation event; `null` not cached; in-process promise sharing; Redis down ⇒ compute per
request. Audience `anon` / `auth` / `org:<id>` — the last only for organisations named on an effective
allow-list of the channel (`contracts/storefront-api.md` §2), because the audience rule
(`audienceCaseSql`) gives an organisation more than any signed-in buyer only through an allow-list.

**Rationale**: a count only places the last-page link; pages are read live, so five minutes of
staleness costs a misplaced link at most. Keying every organisation would multiply counts by
organisations for no difference. An event-driven invalidation (the lifecycle pub/sub pattern of
`MegamenuInvalidator`) would fire on every product change during an import for a value that is
cheap to recompute.

**Principle X**: no queue work — a count is a single bounded read the request needs.

---

## R-10 — The contract shape

`page` on `productListQuerySchema` with its refinement; `pageInfo { page, pageSize }`; a new read
`GET /api/v1/catalog/product-count` → `{ totalItems: number | null }` (not under `/products/…`, where
`count` would collide with a product slug). `paginationSchema` is shared by every cursor endpoint and
stays unchanged. Refusals reuse `400 VALIDATION_FAILED`; no new error code. Pure storefront rules in
`packages/contracts/src/listing-pages.ts` with shared vectors.

**Alternatives rejected**: the total inside the page answer (page 1 would wait); a total in
`paginationSchema`; a second listing endpoint for numbered pages.

---

## R-11 — `/catalog` (OQ-1)

In scope, unfiltered and without `q` (coordinator's ruling): it is the only listing path to products in
no category. Its page N is self-canonical `/catalog?page=N` (220 §3c: no P or C).

---

## R-12 — Cross-cutting concerns

| Concern | Outcome |
| --- | --- |
| Admin permissions, palette, nav | None: no admin surface. |
| Settings | None: time limit, count lifetime, maximum page and link pattern are constants. |
| Audit | None: no write. |
| Tenancy | Audience in the count key; pages read with the listing's own audience condition. |
| Channel scoping | Count keyed by channel; both statements use the listing's channel membership. |
| Redis invalidation | TTL only (R-9). |
| Module activation | `catalog` is non-deactivatable; `search` off changes nothing; `seo` off and `filter_landing_pages` off as FR-070, FR-071. |
| i18n | `commerce.listing.pageSuffix`, `commerce.listing.pageLink` (`commerce.ts`), `pagination.previous` (`core.ts`), EN + PL. |
| Docs | `catalog.md` + Polish: `page`, the count read, page drift, what page N tells search engines; upgrade note `0.117.0.md` EN + PL. |
| Release intent | Changesets: `@endora-commerce/contracts` minor, `@endora-commerce/mod-catalog` minor. |

---

## R-13 — Cross-spec findings

1. **Spec 218** — FR-012 and FR-018 amended for page N ≥ 2 of a canonical state; ruling OQ-3 and the
   rule from `specs/098-storefront-ssr-seo-a11y-suite/` FR-010/FR-012 (provenance) superseded there;
   FR-013 / FR-014 redirects carry the normalised query; a pointer is added to 218's spec (T049).
2. **Spec 220** — its resolver takes page N's head as S; its §3c landing and `/catalog` rows' canonical
   becomes S for page N ≥ 2 (a note for spec 220). Spec 220 reaches `master` after this feature's
   storefront part, so it wires S.
3. **Spec 214** — the key redirect carries the query it is handed; `paths.canonical` is `A`.
4. **Spec 217** — sitemap entries are bare (its FR-018); an assertion only.
5. **Spec 213** — a former-key redirect follows its rule's query handling.
6. **Spec 171 (blog)** — unchanged; aligning it is a possible follow-up.
