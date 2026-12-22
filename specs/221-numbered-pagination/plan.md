# Implementation Plan: Stable numbered pagination with self-canonical pages for category and landing listings

**Branch**: `feat/221-numbered-pagination` | **Date**: 2026-12-22, revised 2026-12-23 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/221-numbered-pagination/spec.md`; GitHub issue #2698. **Target**: 0.117.0 (2026-12-27).
**Measured against**: `origin/master` `370d2c84a3`; PR #2848 (`ba3cd2cfbb`); `origin/integration/217-sitemap-index`
`8a71e7ad82` (carries spec 214); spec 218 on `master`; `specs/220-page-robots-canonical/` as revised.
**Rulings**: all open questions are ruled (spec.md § *Rulings*). This revision replaces the page-map
design: its premise — every page ≈ 2 s — was a planner misestimate fixed in #2848 (research R-3).

## Summary

Unfiltered category pages, `/catalog` (no `q`) and spec 218's landing pages get **numbered pages at
`?page=N` under the default order**; everything else keeps "Next". Page N ≥ 2 at the default page size
is self-canonical with no language alternates and a " – page N" suffix; robots, canonical and
alternates come from spec 220's `resolvePageHead` with page N's own head as S. A server-rendered control
links first, last, ± 1, ± 2 and ± 10ᵏ (≤ 17 hops to any page up to 25 000).

The API gains an optional `page` on `GET /api/v1/catalog/products`, read by plain `OFFSET` (≈ 1 ms on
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
**Performance Goals**: SC-002 (page 1 ≤ 5 ms; pages ≤ 100 of a 160k category ≤ 150 ms; count ≤ 1 s; nothing above 5 s)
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

Every PR is complete on its own: PR-1 – PR-3 add API surface nothing uses yet; PR-4 adds an unused
mode; PR-5 and PR-6 switch the reference storefront and carry their upgrade-note sections.

| PR | Ships | Target | Waits for |
| --- | --- | --- | --- |
| **PR-1** contracts | page/pageInfo/count schemas, `listing-pages` helpers + vectors, changeset | `master` | nothing |
| **PR-2** catalog `page` | page mode in `listProducts`, refusals, 5 s limit, docs EN + PL, changeset | `master` | PR-1; #2848 (only for SC-002's numbers — the code does not depend on it) |
| **PR-3** catalog count | `GET /api/v1/catalog/product-count`, cache, audience, 5 s limit, docs EN + PL, changeset | `master` | PR-1; **#2848** (`joined(alias)`) |
| **PR-4** storefront control | numbered `Pagination` mode, links drop `page`, toolbar range, i18n, designer review | `integration/221-numbered-pagination` | PR-1 on `master` and merged into the integration branch |
| **PR-5** category + `/catalog` pages | `?page=N` on `/c/<key>` and `/catalog`, redirects, body-decided 404, head S, parallel count, upgrade note | `integration/221-numbered-pagination` | PR-2, PR-3 on `master` and merged in; PR-4 |
| **PR-6** landing pages | `?page=N` on `/c/<key>/<slug>`, 218 redirects carrying `page`, pointer in 218's spec | `integration/221-numbered-pagination` | PR-5; spec 218's landing route merged into the integration branch |

`integration/221-numbered-pagination` is cut from `integration/217-sitemap-index` (ruling OQ-10), which
carries spec 214's rewrite of `c/[slug]/page.tsx`, `resolution.ts` and `lib/api/catalog.ts` — the
files PR-5 edits. It reaches `master` after 217. PR-2 and PR-3 go to `master` and must ship in the same
release as PR-5 (OQ-10): if integration/221 misses 0.117.0, the API parts still ship, inert and
documented.

**Named conflict — `catalog-query.service.ts`**: `integration/214-category-url-keys` and
`integration/217-sitemap-index` (which carries 214's commits) both change it — 22 lines in the product
and category reads (≈ lines 2390 – 2750); PR-2 changes `listProducts` (≈ 1127 – 1318) and PR-3 adds a
count method. Hunk-disjoint, but the file is shared: whichever reaches `master` second resolves it
(expected: 217 merges `master` carrying PR-2/PR-3). `index.ts` (214 changes ≈ 1100 – 1840): PR-3
registers its cache beside `CatalogQueryService`, outside that region. Other shared files: spec 218
adds lines to `FilterPanel.tsx` and `commerce.ts` (PR-4's one-line and one-key changes); spec 220's
storefront part edits `c/[slug]/page.tsx` after PR-5, and wires S.

## Risks

- **Deep pages and the landing count are the dear reads** (≤ 2.2 s, ≤ 1.3 s): bounded by the 5 s limit,
  the five-minute count cache and the storefront Data Cache; a crawl of every deep page costs about
  one such read per page (research R-4).
- **Real data may plan differently** than the synthetic corpus; the 5 s limit is the bound, not the
  plan. SC-002 is re-measured (T026) before PR-2 and PR-3 merge.
- **Release timing**: PR-5 and PR-6 ride `integration/217` and spec 218; see the handoff.

## Follow-ups

- Read deep pages from the nearer end (research R-4) if deep-page load shows in production.
- Spec 220 §3c: the landing and `/catalog` rows' canonical becomes S for page N ≥ 2.
- Aligning the blog's page N (research R-13 item 6).

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| A separate count read | Page 1 must not wait for the count (FR-033) | Count in the page answer: every first view waits up to 1.3 s |
| Count audience `org:<id>` for allow-listed organisations only | Correct counts without one key per organisation | One key per organisation: counts multiply for no difference; `auth` for all: an allow-listed buyer's count is short |
| Pure helpers in contracts | One grammar for reference and custom storefronts | Every storefront re-implements the 404/redirect table |

No new runtime, dev or workspace dependency.

## Handoff to `endora-commerce-dev`

PR-1 first; PR-2 and PR-3 in parallel to `master` (PR-3 after #2848). Cut
`integration/221-numbered-pagination` from `integration/217-sitemap-index`; merge `master` into it
once PR-1 – PR-3 are there; then PR-4, PR-5, and PR-6 once spec 218's landing route is merged in. Read:
this plan, research R-3 – R-4 and R-9, `contracts/`, `specs/conventions/contract-surface.md`,
`release-intent.md`, `module-i18n.md`, `module-documentation.md`, `backend-test-suite.md`; for PR-5,
spec 220's `contracts/page-head-resolution.md`. No migration; no generated file changes. Each PR ends
with typecheck, lint, targeted tests and `pnpm --filter '!backend' run test` for the packages touched.
