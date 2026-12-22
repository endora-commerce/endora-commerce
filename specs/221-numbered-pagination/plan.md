# Implementation Plan: Stable numbered pagination with self-canonical pages for category and landing listings

**Branch**: `feat/221-numbered-pagination` | **Date**: 2026-12-22 | **Spec**: [spec.md](./spec.md)
**Input**: `specs/221-numbered-pagination/spec.md`; GitHub issue #2698.
**Measured against**: `origin/master` `370d2c84a3`; `origin/integration/217-sitemap-index`
`8a71e7ad82` (carries spec 214; its non-spec files equal `integration/214-category-url-keys`'s on
2026-12-22); spec 218 as written on `master` (its integration branch held no commit beyond 214's);
`specs/220-page-robots-canonical/` as revised (`contracts/page-head-resolution.md`, FR-015, FR-018).
Every file cited was read at those commits. **Revised** 2026-12-22 after the product-owner review.
**Open questions**: OQ-2 – OQ-5, OQ-7 – OQ-13 open (OQ-1 closed, OQ-6 ruled); the recommendations
are written into the FRs and into this plan. A ruling against one changes the tasks tagged with it.

## Summary

Category listings and spec 218's landing pages get **numbered pages at `?page=N` under their default
order**: page 1 is the bare address, page N ≥ 2 of the plain series (no extra filter, default order,
default page size) declares itself canonical, carries no language alternates, and suffixes its title
and description with " – page N". Robots, canonical and alternates come from spec 220's
`resolvePageHead` with page N's own head as input S, so a category's `noindex`, `nofollow` or
canonical override reaches every page number (ruling OQ-6). Name and price orders keep "Next" by
cursor. A server-rendered control links first, last, ± 1, ± 2 and ± 10ᵏ, so every page of a series up
to the 25 000-page cap is within 17 hops of page 1. Past the end is "not found", decided by the page
body for the requesting visitor; `page` spellings are normalised in one redirect that joins spec
214's and spec 218's and takes the temporary status when any part is temporary.

The listing API (`GET /api/v1/catalog/products`) gains an optional `page` (with `limit` 24, 48 or 96)
and, with it, a `pageInfo` answer member — additive; the cursor stays for API consumers and infinite
scroll. `catalog` answers `page` from a **page map**: one pass records where every page ends and how
many products there are, per listing state, channel, language, audience and page size, in Redis for
ten minutes; each page is then read between two stored boundaries. Measured on 300 000 products over
two runs (research R-3): today's first page of a 168 260-product category costs 1.6 – 2.6 s of
database time on the plan Postgres chooses, OFFSET and keyset alike; a page read between boundaries
costs 1 – 4 ms at any depth, and a map 1.8 – 2.8 s once per state per ten minutes. Builds are coalesced,
limited per process and kept within a 64 MB Redis budget. `/catalog` and `/search` are untouched. No new
dependency, no migration.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.22.2 (backend), Next.js 15 / React 19 (storefront)
**Primary Dependencies**: the existing stack only (Fastify, MikroORM, Zod, ioredis); no new runtime, dev or workspace dependency
**Storage**: PostgreSQL unchanged (no migration); Redis — keys `b2b:catalog:page-map:v1:*`, their locks, correction markers and byte buckets; 30-minute expiry; ≤ 64 MB in total
**Testing**: Vitest — contracts (vectors), catalog co-located unit tests, `backend/test/contract` and `backend/test/integration` (catalog), `backend/test/perf` (page map), storefront component and SEO tests
**Target Platform**: Linux server (API), Next.js storefront
**Project Type**: web application (monorepo: contracts + catalog module + reference storefront)
**Performance Goals**: page read ≤ 20 ms median database time at any depth with a known map; map build ≤ 5 s at 168 260 visible products (SC-002; measured 1 – 4 ms and 1.8 – 2.8 s)
**Constraints**: additive contract (SC-006); one redirect hop at most (FR-004); never a `noindex` beside a canonical (SC-001); a map never read across audiences (FR-013); ≤ 2 builds per process, ≤ 64 MB of Redis (FR-054)
**Scale/Scope**: categories up to 500 000 products (≈ 20 000 pages of 24); page numbers ≤ 25 000 (600 000 products at 24)

## Constitution Check

*Gate before Phase 0; re-checked after the design — passes.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | The listing, its statement and the page map are `catalog`'s; the storefront rules are pure helpers in contracts; the head is spec 220's resolver with this feature's S; no other module's table is read — price pages stay on `ListingPriceOrderPort` and are not numbered (research R-5); the search index is not used (R-6). |
| II API-first | Pass | `productListQuerySchema.page`, `productListPageInfoSchema`, `PRODUCT_LIST_MAX_PAGE` and `listing-pages.ts` (+ vectors) are written first (PR-1); additive (`contracts/storefront-api.md` §3). |
| III TDD (NN) | Pass | Every phase opens with failing tests; FR → test map in `tasks.md`; shared vectors run by contracts and storefront. |
| IV YAGNI / deps | Pass | No dependency, no migration, no setting, no new error code (`RATE_LIMITED` reused); numbered pages for the default order only (name orders gain nothing from a map, R-5); `/catalog`, price pages and the blog left as they are; today's cursor cost is a follow-up (OQ-12). |
| V / VI / VIII | Pass | `page`, `pageInfo`, `listing-page-map.ts`, Redis key `b2b:catalog:page-map:v1:`; English artefacts; `check:naming`, `check:language`. |
| VII SEO / performance | Pass | Server-rendered, self-canonical page N; crawlable links within 17 hops (R-7); no paginated address in a sitemap; page reads 1 – 4 ms measured. |
| IX UI reuse | Pass | The existing `Pagination` component gains an optional mode (default `cursor`, so `/catalog` and `account/notifications` are unchanged), styled with the existing button primitives, `LocalizedLink`; designer review before PR-3 merges. |
| X Queues | Pass, justified | A rebuild is one idempotent read (≤ 3 s) the next request needs, triggered by reads; kept in process and bounded there — coalesced per key, ≤ 2 per process, 5 s wait cap, detached rebuilds skipped rather than queued, abandoned after 5 s on shutdown, on a fresh `emFactory` fork (research R-9; `contracts/page-map.md` §5). A job would add a round trip and load the Redis the budget protects. |
| XI Tenancy (NN) | Pass | Page maps keyed by audience (`anon` / `auth` / `org:<id>`); the listing's own audience condition builds them; "not found" decided from the viewer's own answer (FR-003); isolation test (T024). |
| XII Channel scoping (NN) | Pass | Maps keyed by channel and built by the listing statement, which reaches membership through `entityIdsInChannelSubquery`. |
| XIII Command Bus (NN) | N/A | No write; the page map is derived cache state. |
| XIV Entity-agnostic | N/A | No field added. |
| XV Untouched core | Pass | A custom storefront adopts the feature through the published helpers and API (upgrade note); no deployment names. |
| XVI Palette | N/A | No admin surface. |
| XVII Toggleable (NN) | Pass | `catalog` is non-deactivatable; `search` off changes nothing (FR-044); `seo` off keeps the storefront's own page-N head and withdraws only what specs 218 and 220 withdraw (FR-070); `filter_landing_pages` off ⇒ every landing page number "not found" (FR-071). No new gate. |

*Performance & Scale Targets*: improves the reference storefront's category pages (R-3, R-4); SC-002
measured by T026 before PR-2 merges; the Redis budget is stated in the operations docs (T029).

## Decisions (summary of research.md)

| # | Question | Decision |
| --- | --- | --- |
| R-1 | Address | `?page=N`; page 1 bare. Path segments collide with spec 218's `/c/<key>/<slug>` and 214's one-segment guard |
| R-2 | Head (OQ-5, OQ-6, OQ-8, OQ-9) | Page N's own head S (canonical state N ≥ 2: self, no alternates; otherwise the bare listing) into spec 220's `resolvePageHead`; " – page N" suffix; introductions page 1 only |
| R-3 | Cost | Measured twice: today every page ≈ 2 s on the chosen plan; OFFSET adds nothing there and is linear on an index plan; count = full pass; reads between boundaries 1 – 4 ms; name ≈ 3 s under every design |
| R-4 | Finding page N (OQ-7) | Page map per state × channel × language × audience × page size (24/48/96), ≤ 25 000 boundaries packed 24 B each; 10-minute soft age; corrective rebuild on overflow, empty or overshot page ≤ 1/min; coalesced, ≤ 2 builds/process, 3 s lock wait, 16 MB in-process fallback, 64 MB Redis budget |
| R-5 | Orders (OQ-3) | Numbers for the default order only; name and price keep the cursor |
| R-6 | Search index | `page` always answered from the database; the index's 1 000-hit ceiling is documented (`search.ts`) |
| R-7 | Links (OQ-4) | First, last, ± 1, ± 2, ± 10ᵏ: ≤ 14 links, ≤ 17 hops up to 25 000 pages (swept) |
| R-8 | Normalisation (OQ-2) | Decided before key resolution; one redirect, 308 for spellings, 307 for state rows, temporary when any merged part is; "not found" for junk and past the end, decided by the body |
| R-9 | Caching, Principle X | Audience-keyed maps, TTL only; rebuilds in process, bounded; fresh EM fork |
| R-10 | Contract | Optional `page` (≤ 25 000) with `limit` ∈ {24, 48, 96}; optional `pageInfo`; `400 VALIDATION_FAILED` for combinations; pure helpers + vectors in contracts |
| R-11 | `/catalog` (OQ-1, closed) | Out of scope by the issue's scope; cursor mode is the control's default |

## Project Structure

### Documentation (this feature)

```text
specs/221-numbered-pagination/
├── spec.md
├── plan.md                 # this file
├── research.md             # R-1 – R-13, with the measurement (R-3, R-6, R-7)
├── data-model.md           # no database change; the page map
├── quickstart.md
├── contracts/
│   ├── storefront-api.md   # the listing API: page, pageInfo, refusals
│   ├── listing-pages.md    # storefront grammar, head decision table, control
│   └── page-map.md         # catalog-internal algorithm
├── checklists/requirements.md
└── tasks.md
```

### Source Code

```text
packages/contracts/src/
├── catalog.ts                        # PR-1: PRODUCT_LIST_MAX_PAGE, PRODUCT_LIST_PAGE_SIZES, productListPageSchema, page + refinement on productListQuerySchema, productListPageInfoSchema (appended near productListQuerySchema; 214's hunks are elsewhere)
├── catalog-product-list-page.test.ts # PR-1: NEW (beside catalog-product-list-ids.test.ts)
├── listing-pages.ts                  # PR-1: NEW isDefaultListingOrder, isNumberedListingState, readListingPageParam, isCanonicalListingState, listingPageLinks
├── listing-pages.vectors.ts          # PR-1: NEW shared vectors (incl. SC-004 sweep)
├── listing-pages.test.ts             # PR-1: NEW
└── index.ts                          # PR-1: export

packages/modules/catalog/
├── src/backend/services/listing-page-map.ts        # PR-2: NEW build / read / store / coalesce / limit / budget (contracts/page-map.md)
├── src/backend/services/listing-page-map.test.ts   # PR-2: NEW
├── src/backend/services/catalog-query.service.ts   # PR-2: page mode in listProducts (214's hunks are in the category/product reads, not here)
├── src/backend/routes.public.ts                    # PR-2: parse page and limit, refusals, useMeili exclusion
├── src/backend/index.ts                            # PR-2: register the page map beside CatalogQueryService (Redis, emFactory, onClose) — not in the region 214 changed
├── docs/catalog.md                                 # PR-2: page, pageInfo, what page N tells search engines (English)
└── (docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/catalog.md)   # PR-2: Polish

docs/docs/operations/queue-consumers.md (+ Polish)  # PR-2: the page maps' Redis budget beside the queues

backend/test/
├── contract/catalog/product-list-page.test.ts      # PR-2: NEW API contract, refusals, compatibility
├── integration/catalog/listing-page-map.test.ts    # PR-2: NEW invariants, audiences, channel isolation, corrections
└── perf/catalog/listing-page-map.bench.ts          # PR-2: NEW SC-002 bench (research R-3 corpus)

storefront/
├── components/Pagination.tsx                       # PR-3: optional numbered mode
├── components/CatalogToolbar.tsx, FilterPanel.tsx, mobile/MobileFilterSheet.tsx  # PR-3: drop page; toolbar range from–to
├── lib/i18n/messages/commerce.ts, core.ts          # PR-3: pageSuffix, pageLink, pagination.previous (EN + PL)
├── test/catalog/pagination-numbered.test.tsx       # PR-3: NEW
├── lib/api/catalog.ts                              # PR-4: page in ListProductsQuery, pageInfo in the answer
├── app/(catalog)/c/[slug]/page.tsx                 # PR-4: read page first, one redirect, page N, body-decided 404, head S, control
├── test/catalog/category-pages.test.tsx            # PR-4: NEW
├── test/seo/listing-page-head.test.ts              # PR-4: NEW head table (SC-001)
├── test/seo/sitemap-no-page.test.ts                # PR-4: NEW FR-027
├── app/(catalog)/c/[slug]/[landing]/page.tsx       # PR-5: (spec 218's route) page N, head, content page 1 only
└── test/catalog/landing-pages-numbered.test.tsx    # PR-5: NEW

specs/218-filter-landing-pages/spec.md              # PR-5: pointer to FR-026's amendment
docs/docs/upgrading-an-instance/0.117.0.md (+ Polish)   # PR-4 (category), PR-5 (landing section)
.changeset/2698-numbered-pagination-contracts.md          # PR-1
.changeset/2698-numbered-pagination-catalog.md            # PR-2
```

**Structure Decision**: no new module — the listing is `catalog`'s and the page map is part of
answering it (Principle I: extend the owner). Pure storefront rules go to contracts so custom
storefronts share them. Tests co-located for the module
(`specs/106-module-owned-tests/contracts/module-test-ownership.md` §2), plus contract, integration and
perf suites under `backend/test/`. PR-4 edits `c/[slug]/page.tsx` directly rather than spec 218's
`CategoryListing` / `listing-metadata.ts`, so category pages do not wait for spec 218.

## Delivery — pull requests

The bases follow who rewrites the files. Spec 214 rewrites `c/[slug]/page.tsx`, `resolution.ts` and
`lib/api/catalog.ts` and lives only on integration branches: `integration/217-sitemap-index` carries
it and reaches `master` first; `integration/220-page-robots-canonical` is cut from 217 and reaches
`master` after it; `integration/218-filter-landing-pages` is cut from 214. Verified on 2026-12-22 with
`git diff origin/master...origin/integration/<n> -- <files>`: of the files PR-1 – PR-3 touch, 214 edits
`contracts/src/catalog.ts` (hunks elsewhere than `productListQuerySchema`), `contracts/src/index.ts`
(export lines), catalog `index.ts` (registration and close region, lines ~1100 – 1840) and
`catalog.md` (§ *Editing a category*); `catalog-query.service.ts` only in the product and category
reads (lines ~2390 – 2750), not `listProducts`; no 214, 217 or 220 change touches `routes.public.ts`,
`Pagination.tsx`, `CatalogToolbar.tsx` or the i18n catalogues; 218's plan adds `landingHref` /
`formAction` to `FilterPanel.tsx` and one key to `commerce.ts`.

| PR | Ships | Base → target | Depends on | Parallel with | Why this base |
| --- | --- | --- | --- | --- | --- |
| **PR-1** contracts | `page`, `pageInfo`, max page, page sizes, pure helpers + vectors, changeset | `master` | — | everything | additive; hunk-disjoint from 214; 220's contracts part adds its own file |
| **PR-2** catalog | page map, page mode, route, tests, catalog docs and operations note EN + PL, changeset | `master` | PR-1 | PR-3, 214, 217, 218, 220 | `listProducts` and `routes.public.ts` are untouched by the others; the `index.ts` registration goes beside `CatalogQueryService`'s, away from 214's region |
| **PR-3** control | optional numbered `Pagination`, links drop `page`, toolbar range, i18n EN + PL, designer review | `master` | PR-1 | PR-2, everything | inert until used; the 218 overlap is one dropped-parameter line in `FilterPanel` and one key in `commerce.ts` |
| **PR-4** category pages | `/c/<key>?page=N`, redirects, body-decided 404, head S, upgrade note EN + PL | `integration/217-sitemap-index` | PR-1 – PR-3 on `master` and merged into 217 | 218, 220 | the earliest branch carrying 214's rewrite of the same files; 220 and 218 inherit it through the merge of 217 they must do anyway |
| **PR-5** landing pages | `/c/<key>/<slug>?page=N`, 218 FR-013/FR-014 redirects with `page`, pointer in 218's spec, upgrade-note section | `integration/218-filter-landing-pages` | PR-4 and 218's landing route on that branch | — | ships with the landing route, so no landing page ever reaches `master` with a head its spec contradicts |

**Who rebases**: on a shared file, the branch that reaches the shared base second carries the other's
lines. Expected order and consequence: PR-1 – PR-3 land first (217, 218 and 220 pick them up when they
next merge `master`, mechanically); PR-4 lands on 217 before 220's storefront part, so **spec 220**
wires page N's head as S when it merges 217 (its contract already takes S as an input), and **spec
218**'s PR-4 / PR-9 move PR-4's lines into `CategoryListing` and `listing-metadata.ts` when 218 merges
217 or `master`. If 218's extraction lands first instead, PR-4 is written against it.

Fallback if the coordinator prefers not to add PR-4 to 217's train: `integration/221-numbered-pagination`
cut from `integration/217-sitemap-index`, merged to `master` right after 217; then whichever of 220 and
221 reaches `master` second rebases `page.tsx` (*OQ-10*).

## Risks

- **The planner on real data may choose differently** than on the synthetic corpus (research R-3,
  limits). The page-read statement is cheap on the plan it was measured with *and* bounded on both
  sides, so a different plan can only be cheaper than a full evaluation; T026 re-measures on the
  reference corpus before PR-2 merges.
- **Cold states in bulk** (a crawler entering many filter combinations, OQ-13 (a)): each costs one
  1 – 3 s pass, about one of today's cursor pages; at most 2 per process run at once and the rest wait
  ≤ 5 s; past that page 1 opens as today (cursor "Next") and page N ≥ 2 fails as a failed listing read
  does, which a crawler retries. Ruling OQ-13
  (b) removes the filtered states from the load.
- **Redis memory** shared with BullMQ (`noeviction`): bounded by the 64 MB budget enforced at store
  time; past it maps are served from the per-process fallback and `warn` is logged (T029 documents
  it).
- **Page drift** between rebuilds (FR-051): visible as pages of 23 or 26 products for up to ten
  minutes; overflow, empty and overshot pages are corrected at once, ≤ 1 per key per minute.
- **Shared files with specs 214, 217, 218, 220**: handled by the bases and the rebase rule above.

## Follow-ups (not in this feature)

- Today's cursor pages of large categories cost ≈ 2 s (research R-3): rewrite the statement so the
  planner can walk `products_created_at_index` (OQ-12).
- Numbered pages for `/catalog` if a shop asks (OQ-1, closed as out of scope).
- Aligning the blog's page N with FR-003 and FR-022 (research R-13 item 6).
- Spec 220 §3c: its landing row's canonical becomes S for page N ≥ 2 (research R-13 item 2).

## Complexity Tracking

| Item | Why needed | Simpler alternative rejected because |
| --- | --- | --- |
| Page map in Redis (`listing-page-map.ts`), default order only | "Last page" needs a full pass for the count anyway; keeping the boundaries that pass yields makes every default-order page 1 – 4 ms instead of ~2 s (R-3, R-4) | OFFSET + cached count is **parity with today** — every page ~2 s, as every cursor page costs now — so it would not regress, but it gains nothing and still needs the same pass for the count. The map is worth its code for the default order because that is the order of every canonical page and of the reference storefront's category pages. For name orders it buys nothing (~3 s either way), so they keep the cursor; a page cap leaves deep products unreachable |
| Build coalescing, per-process limit, 3 s lock wait, in-process fallback, byte budget | A public anonymous endpoint can ask for many cold states at once, Redis can be down, and the Redis is BullMQ's (`noeviction`) | A plain lock (stampede on a cold key, no coalescing when Redis is down); Redis eviction (cannot be used beside BullMQ); a BullMQ job (Principle X note above) |
| Pure helpers in contracts | One grammar for the reference and custom storefronts, held by shared vectors | Storefront-only helpers: every custom storefront re-implements the 404/redirect table |

No new runtime, dev or workspace dependency.

## Handoff to `endora-commerce-dev`

Start with PR-1 (tasks Phase 1 – 2), then PR-2 and PR-3 in parallel, all to `master`. PR-4 targets
`integration/217-sitemap-index` once that branch has merged a `master` carrying PR-1 – PR-3 (the
coordinator merges it); PR-5 targets `integration/218-filter-landing-pages` once it carries PR-4 and
218's landing route. Read first: this plan, research R-3 – R-5 and R-9 (the plain range predicate is
load-bearing; the concurrency rules are tested), `contracts/`, and `specs/conventions/contract-surface.md`,
`release-intent.md`, `module-i18n.md`, `module-documentation.md`, `backend-test-suite.md`; for PR-4,
spec 220's `contracts/page-head-resolution.md` and spec 218's `contracts/seo-listing-robots.md`. No
migration; `composer:generate` / `manifests:generate` are not affected (no manifest change). Every PR
ends with typecheck, lint, the targeted tests and `pnpm --filter '!backend' run test` for the packages
touched; the contract and integration suites run on `master` afterwards (D-198) — run the new ones
locally with `pnpm --filter backend exec vitest run <path>` against `pnpm run dev:infra:test`.
