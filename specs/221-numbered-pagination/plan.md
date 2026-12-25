# Implementation Plan: Stable numbered pagination with self-canonical pages for category and landing listings

**Branch**: `feat/221-numbered-pagination` | **Date**: 2026-12-22, revised 2026-12-22 (review fixes) | **Spec**: [spec.md](./spec.md)
**Input**: `specs/221-numbered-pagination/spec.md`; GitHub issue #2698. **Target**: 0.117.0 (2026-12-27).
**Measured against**: `origin/master` `370d2c84a3`; PR #2848 (`f8311955ab`); `origin/integration/217-sitemap-index`
`8a71e7ad82` (carries spec 214); spec 218 on `master`; `specs/220-page-robots-canonical/` as revised.
**Rulings**: all open questions are ruled (spec.md § *Rulings*). This revision replaces the page-map
design: its premise — every page ≈ 2 s — was a planner misestimate fixed in #2848 (research R-3).

## Summary

Unfiltered category pages, `/catalog` (no `q`) and spec 218's landing pages get **numbered pages at
`?page=N` under the default order**; everything else keeps "Next". Page N ≥ 2 at the default page size
is self-canonical with no language alternates and a " – page N" suffix; robots, canonical and
alternates come from spec 220's `resolvePageHead` with page N's own head as S. A server-rendered control
links first, last, ± 1, ± 2 and ± 10ᵏ (≤ 17 hops to any page up to 25 000).

The API gains an optional `page` (with `limit` ≤ 96) on `GET /api/v1/catalog/products`, read by plain `OFFSET` (≈ 1 ms on
page 1, ≤ 0.7 s at page 1 000, ≤ 2.2 s at the end of a 240 000-product listing), and a new
`GET /api/v1/catalog/product-count` (25 ms – 1.3 s, joined form from #2848), cached five minutes per
listing × channel × language × audience. Both statements run under a 5 s limit. The storefront reads
the page and the count in parallel and streams the control, so products never wait for the count; an
unknown count renders previous/next only. No migration, no dependency, no background work.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.22.2; Next.js 15 / React 19
**Primary Dependencies**: existing only
**Storage**: PostgreSQL unchanged; Redis keys `b2b:catalog:product-count:v1:*` and `b2b:catalog:allow-listed-orgs:v1:*` (integers / small arrays, `EX 300`)
**Testing**: Vitest — contracts vectors, catalog co-located unit tests, `backend/test/contract` and `integration` (catalog), storefront component and SEO tests
**Project Type**: web application (contracts + catalog module + reference storefront)
**Performance Goals**: SC-002 (page 1 of an unfiltered listing ≤ 10 ms; pages ≤ 100 of a 160k category ≤ 150 ms; count ≤ 1 s; nothing above 5 s)
**Constraints**: additive contract; one redirect hop; never `noindex` beside a canonical; counts never across audiences; page 1 never waits for the count
**Scale/Scope**: listings up to ~250 000 products measured; page numbers ≤ 25 000

## Constitution Check

*Gate before Phase 0; re-checked after the design — passes.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | Listing and count are `catalog`'s; storefront rules are pure helpers in contracts; head via spec 220's resolver; no other module's table read. |
| II API-first | Pass | `page`, `pageInfo`, `productCountResponseSchema`, `listing-pages.ts` written first (PR-1); additive. |
| III TDD (NN) | Pass | Each PR opens with failing tests; FR → test map in `tasks.md`. |
| IV YAGNI / deps | Pass | No dependency, migration, setting or error code; no page map, no background work; `OFFSET` + one cached count is the least design the measurements allow (R-4). |
| V / VI / VIII | Pass | English artefacts; `check:naming`, `check:language`. |
| VII SEO / performance | Pass | Server-rendered self-canonical pages, crawlable links ≤ 17 hops, no paginated sitemap entry; bounds in R-4. |
| IX UI reuse | Pass | `Pagination` gains an optional mode (default cursor); existing primitives; designer review. |
| X Queues | Pass | No queue work: two bounded reads per request. |
| XI Tenancy (NN) | Pass | Count keyed by audience (`org:<id>` for allow-listed organisations); pages read with the listing's audience condition; "not found" from the viewer's own read. |
| XII Channel scoping (NN) | Pass | Count keyed by channel; both statements use the listing's channel membership. |
| XIII Command Bus (NN) | N/A | No write. |
| XIV / XVI | N/A | No field, no admin surface. |
| XV Untouched core | Pass | Custom storefronts adopt through the published helpers and API. |
| XVII Toggleable (NN) | Pass | `catalog` non-deactivatable; `seo` off and `filter_landing_pages` off as FR-070, FR-071. |

## Decisions (summary of research.md)

| # | Question | Decision |
| --- | --- | --- |
| R-1 | Address | `?page=N`; page 1 bare |
| R-2 | Scope and head | Numbered: unfiltered category, landing, `/catalog` without `q`, default order; canonical at 24; S into `resolvePageHead` |
| R-3 | Cost | Measured after #2848: shallow `OFFSET` ≤ 20 ms to page 50; end of 240k listing ≈ 2.2 s; count joined 25 ms – 1.3 s |
| R-4 | Page N (OQ-7) | `OFFSET` + cached count; 5 s statement limit; parallel count with streamed control; no page map; drift documented |
| R-5 | Other orders, filters | Keep "Next" (OQ-3, OQ-13) |
| R-6 | Search index | Database only |
| R-7 | Links (OQ-4) | ± 1, ± 2, ± 10ᵏ, first, last: ≤ 17 hops, ≤ 14 links |
| R-8 | Normalisation (OQ-2) | One redirect, 308 respellings / 307 state; 404 from the viewer's read |
| R-9 | Count cache | Redis 5 min, in-process sharing, audience `org:<id>` only for allow-listed organisations |
| R-10 | Contract | `page`, `pageInfo { page, pageSize }`, `GET /api/v1/catalog/product-count` |
| R-11 | `/catalog` (OQ-1) | In scope without filters or `q` |

## Project Structure

### Documentation (this feature)

```text
specs/221-numbered-pagination/
├── spec.md · plan.md · research.md · data-model.md · quickstart.md · tasks.md
├── contracts/storefront-api.md   # page, pageInfo, product-count
├── contracts/listing-pages.md    # storefront grammar, head inputs, control, rendering
└── checklists/requirements.md
```

### Source Code

```text
packages/contracts/src/
├── catalog.ts                          # PR-1: PRODUCT_LIST_MAX_PAGE, productListPageSchema, page + refinement, productListPageInfoSchema, productCountResponseSchema
├── catalog-product-list-page.test.ts   # PR-1: NEW
├── listing-pages.ts, listing-pages.vectors.ts, listing-pages.test.ts   # PR-1: NEW
└── index.ts                            # PR-1: export

packages/modules/catalog/
├── src/backend/services/catalog-query.service.ts   # PR-2: page mode in listProducts (offset, 5 s limit); PR-3: countProducts
├── src/backend/services/product-count-cache.ts     # PR-3: NEW Redis cache, in-process sharing, allow-listed set
├── src/backend/services/product-count-cache.test.ts# PR-3: NEW
├── src/backend/routes.public.ts                    # PR-2: parse page, refusals, useMeili; PR-3: GET /api/v1/catalog/product-count
├── src/backend/index.ts                            # PR-3: register the count cache (Redis)
└── docs/catalog.md (+ Polish)                      # PR-2, PR-3

backend/test/contract/catalog/product-list-page.test.ts    # PR-2: NEW
backend/test/contract/catalog/product-count.test.ts        # PR-3: NEW
backend/test/integration/catalog/product-list-page.test.ts # PR-2: NEW positions, audiences
backend/test/integration/catalog/product-count.test.ts     # PR-3: NEW audiences, allow-list, timeout

storefront/
├── components/Pagination.tsx, CatalogToolbar.tsx, FilterPanel.tsx, mobile/MobileFilterSheet.tsx   # PR-4
├── lib/i18n/messages/commerce.ts, core.ts          # PR-4
├── lib/api/catalog.ts                              # PR-5: page, pageInfo, getProductCount
├── app/(catalog)/c/[slug]/page.tsx                 # PR-5
├── app/(catalog)/catalog/page.tsx                  # PR-5
├── app/(catalog)/c/[slug]/[landing]/page.tsx       # PR-6 (spec 218's route)
└── test/…                                          # per PR, tasks.md

docs/docs/upgrading-an-instance/0.117.0.md (+ Polish)   # PR-5, PR-6 section
specs/218-filter-landing-pages/spec.md                  # PR-6: pointer to FR-026
```

**Structure Decision**: no new module; the listing and its count are `catalog`'s.

## Delivery — pull requests

**Never the API alone** (ruling OQ-10): PR-1 – PR-5 all target `integration/221-numbered-pagination`,
cut from `integration/217-sitemap-index`, and reach `master` together when that branch merges.
Inside the branch every PR is complete on its own: PR-1 – PR-3 add API surface nothing uses yet; PR-4
adds an unused mode; PR-5 switches the reference storefront. PR #2848 (`f8311955ab`) reaches the
branch by merging `master` into it once #2848 is on `master`. Landing pages (PR-6) ship with spec 218
and hold nothing else.

| PR | Ships | Target | Waits for |
| --- | --- | --- | --- |
| **PR-1** contracts | page/pageInfo/count schemas, `PRODUCT_LIST_MAX_PAGE`, `PRODUCT_LIST_PAGE_MAX_LIMIT`, `listing-pages` helpers + vectors, changeset | `integration/221-numbered-pagination` | the branch |
| **PR-2** catalog `page` | page mode in `listProducts`, refusals incl. `limit` > 96, known-count short-circuit (reads the cache PR-3 writes; a no-op until then), 5 s limit, docs EN + PL, changeset | same | PR-1; #2848 merged in |
| **PR-3** catalog count | `GET /api/v1/catalog/product-count`, cache (5 min; unknown 60 s), audience, 5 s limit, docs EN + PL, changeset | same | PR-1; #2848 merged in (`joined(alias)`) |
| **PR-4** storefront control | numbered `Pagination` mode, links drop `page`, toolbar range, i18n, designer review | same | PR-1 |
| **PR-5** category + `/catalog` pages | `?page=N` on `/c/<key>` and `/catalog`, redirects, 404 decided before the streamed boundary, head S, parallel count, upgrade-note section | same | PR-2, PR-3, PR-4 |
| **PR-6** landing pages | `?page=N` on `/c/<key>/<slug>`, 218 redirects carrying `page`, pointer in 218's spec, upgrade-note section | `integration/218-filter-landing-pages` | 218's landing route; PR-1 – PR-5 in that branch (by merging `master` after integration/221 lands, or `integration/221` itself) |

The integration branch carries spec 214's rewrite of `c/[slug]/page.tsx`, `resolution.ts` and
`lib/api/catalog.ts` — the files PR-5 edits — and reaches `master` after 217.

**Upgrade note** (rule until 0.117.0): PRs that go straight to `master` do not edit
`docs/docs/upgrading-an-instance/0.117.0.md`; PRs to an integration branch keep their section in the
branch. PR-5 and PR-6 target integration branches, so each keeps its section (EN + PL).

**Named conflict — `catalog-query.service.ts`**: `integration/214-category-url-keys` and
`integration/217-sitemap-index` (which carries 214's commits) both change it — 22 lines in the product
and category reads (≈ lines 2390 – 2750). PR-2 changes `listProducts` (≈ 1127 – 1318) and PR-3 adds a
count method. Because integration/221 is cut from 217, PR-2 and PR-3 are written on top of 214's
change and do not conflict with it inside the branch; the conflict surfaces if `master` gains another
change to the file before 217 lands, and is resolved where `master` is merged into the branch.
`index.ts` (214 changes ≈ 1100 – 1840): PR-3 registers its cache beside `CatalogQueryService`, outside
that region. Other shared files: spec 218 adds lines to `FilterPanel.tsx` and `commerce.ts` (PR-4's
one-line and one-key changes); spec 220's storefront part edits `c/[slug]/page.tsx` after this
branch, and wires S.

## Risks

- **Deep pages and the landing count are the dear reads** (≤ 2.2 s, ≤ 1.3 s): bounded by the 5 s limit,
  the five-minute count cache and the storefront Data Cache; a crawl of every deep page costs about
  one such read per page (research R-4).
- **Real data may plan differently** than the synthetic corpus; the 5 s limit is the bound, not the
  plan. SC-002 is re-measured (T026) before PR-2 and PR-3 merge.
- **Release timing**: the whole feature rides `integration/217` into 0.117.0; if 217 slips, the
  feature slips with it — the API does not ship alone. PR-6 rides spec 218.
- **Request volume**: both reads are under the platform's global limiter (FR-052); this feature relies on
  its own per-request bounds, FR-040 – FR-043, FR-050 and FR-051.

## Follow-ups

- Read deep pages from the nearer end (research R-4) if deep-page load shows in production. No issue
  until a shop reports it.
- Spec 220 §3c: the landing and `/catalog` rows' canonical becomes S for page N ≥ 2. Done in spec 220.
- Aligning the blog's page N (research R-13 item 6): its canonical and title are done (#3036); its page
  suffix and its reading of `page` are issue #3067.

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| A separate count read | Page 1 must not wait for the count (FR-033) | Count in the page answer: every first view waits up to 1.3 s |
| Count audience `org:<id>` for allow-listed organisations only | Correct counts without one key per organisation | One key per organisation: counts multiply for no difference; `auth` for all: an allow-listed buyer's count is short |
| Pure helpers in contracts | One grammar for reference and custom storefronts | Every storefront re-implements the 404/redirect table |

No new runtime, dev or workspace dependency.

## Handoff to `endora-commerce-dev`

Cut `integration/221-numbered-pagination` from `integration/217-sitemap-index` and merge `master`
(with #2848) into it. PR-1 first; PR-2, PR-3 and PR-4 in parallel; PR-5 last; all to that branch. PR-6
goes to `integration/218-filter-landing-pages` when it carries the landing route and PR-1 – PR-5. Read:
this plan, research R-3 – R-4 and R-9, `contracts/`, `specs/conventions/contract-surface.md`,
`release-intent.md`, `module-i18n.md`, `module-documentation.md`, `backend-test-suite.md`; for PR-5,
spec 220's `contracts/page-head-resolution.md`. No migration; no generated file changes. Each PR ends
with typecheck, lint, targeted tests and `pnpm --filter '!backend' run test` for the packages touched.
