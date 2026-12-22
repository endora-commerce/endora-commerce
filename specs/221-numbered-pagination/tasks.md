---
description: "Task list for feature 221 — stable numbered pagination with self-canonical pages"
---

# Tasks: Stable numbered pagination with self-canonical pages for category and landing listings

**Input**: `specs/221-numbered-pagination/` — `plan.md`, `spec.md`, `research.md` (R-1 – R-13),
`data-model.md`, `contracts/` (`storefront-api.md`, `listing-pages.md`, `page-map.md`), `quickstart.md`.
**Measured against**: `origin/master` `370d2c84a3`; `origin/integration/217-sitemap-index`
`8a71e7ad82` (carries 214); spec 218 on `master`; spec 220 as revised. **Revised** 2026-12-22.

**Tests**: required — Constitution III (TDD, NN). In every phase a test task comes **before** the
implementation task it proves and must be seen **failing** first. Each PR ends with its own
verification task (typecheck, lint, targeted tests, `pnpm --filter '!backend' run test` for the
packages touched).

**Open questions**: OQ-2 – OQ-5, OQ-7 – OQ-13 (spec.md; OQ-1 closed, OQ-6 ruled). A task that
implements a recommendation keeps its `[OQ-n]` tag; a ruling against it changes those tasks only. None
blocks the start of PR-1 – PR-3.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 category pages, US2 links, US3 landing pages, US4 canonical
  states, US5 API and cursor, US6 name and price orders)
- Paths: `CON/` = `packages/contracts/src/`, `CAT/` = `packages/modules/catalog/`, `SF/` = `storefront/`,
  `BT/` = `backend/test/`

## Shipping: phases → pull requests

| PR | Phases | Ships | Depends on | Target |
| --- | --- | --- | --- | --- |
| **PR-1** contracts | 1, 2 | `page`, `pageInfo`, max page, page sizes, pure helpers + vectors | — | `master` |
| **PR-2** catalog page map + API | 3 | page map, page mode, route, tests, catalog docs, operations note | PR-1 | `master` |
| **PR-3** pagination control | 4 | numbered `Pagination`, links drop `page`, toolbar range, i18n | PR-1 (parallel with PR-2) | `master` |
| **PR-4** category pages | 5 | `/c/<key>?page=N`, redirects, 404, head S, upgrade note | PR-1 – PR-3 merged into 217 | `integration/217-sitemap-index` `[OQ-10]` |
| **PR-5** landing pages | 6 | `/c/<key>/<slug>?page=N`, 218 pointer, upgrade-note section | PR-4 and 218's landing route on that branch | `integration/218-filter-landing-pages` `[OQ-10]` |

---

## Phase 1: Setup (PR-1)

- [ ] T001 [P] Changeset `.changeset/2698-numbered-pagination-contracts.md`
  (`@endora-commerce/contracts`: minor) per `specs/conventions/release-intent.md`: names the optional
  `page` on `productListQuerySchema`, `productListPageInfoSchema`, `PRODUCT_LIST_MAX_PAGE`,
  `PRODUCT_LIST_PAGE_SIZES` and the `listing-pages` helpers.

## Phase 2: Contracts (PR-1) — blocks every later phase

- [ ] T002 [P] [US5] [US6] Failing NEW `CON/catalog-product-list-page.test.ts` (beside
  `catalog-product-list-ids.test.ts`): `page` accepted for 1 and 25 000, refused for 0, −1, 1.5,
  25 001 and a non-number; refused beside `cursor`, `q`, `ids`, `changedSince`, `sort=name`,
  `sort=-name`, `sort=price`, `sort=-price`, `minPrice`, `maxPrice`, each with `path: ['page']`;
  `limit` 24, 48, 96 and absent accepted with `page`, 1, 50 and 200 refused with `path: ['limit']`
  (and still accepted without `page`); accepted beside `filter[category]`, attribute filters and
  `sort` absent / `relevance` / `-createdAt`; `productListPageInfoSchema` round trip; a query without
  `page` parses to exactly today's object (FR-040, FR-042, FR-045, SC-006) `[OQ-3]`.
- [ ] T003 [P] [US1] [US2] [US4] [US6] Failing `CON/listing-pages.test.ts` over NEW
  `CON/listing-pages.vectors.ts`: every row of `contracts/listing-pages.md` §2 with its status
  (`permanent`), including combined rows (`?sort=price&page=03&cursor=x` → one 307) — FR-002, FR-003,
  SC-005 `[OQ-2]` `[OQ-3]`; `isDefaultListingOrder` (absent, `relevance`, `-createdAt` → true;
  `name`, `price` → false) and `isNumberedListingState` (FR-012) `[OQ-13]`; `isCanonicalListingState`
  (filters, price bound, `sort=-createdAt` canonical, `limit` absent / 24 / 48, view ignored) — FR-020
  `[OQ-9]`; `listingPageLinks` for spec.md US2's two examples (FR-030, FR-031); SC-004's sweep —
  every total 1 – 2 000, every 53rd total to 25 000, every total within 10 of 10 000 and of 20 000,
  and 25 000 — every page reachable from page 1 in ≤ 17 hops with ≤ 14 links per page `[OQ-4]`.
- [ ] T004 [US5] Implement the additions in `CON/catalog.ts` (`contracts/storefront-api.md` §1 – §2),
  appended near `productListQuerySchema`. T002 green.
- [ ] T005 [US1] [US2] [US4] Implement `CON/listing-pages.ts`; export it and the vectors from
  `CON/index.ts`. T003 green.
- [ ] T006 Verify PR-1: `pnpm run build:packages`, `pnpm --filter @endora-commerce/contracts run
  typecheck`, `lint`, `test`; `pnpm --filter backend run check:release-intent -- --since origin/master`.

## Phase 3: Catalog page map and API (PR-2) — US5, US1 (backend)

- [ ] T010 [P] Changeset `.changeset/2698-numbered-pagination-catalog.md`
  (`@endora-commerce/mod-catalog`: minor): `GET /api/v1/catalog/products` accepts `page` and answers
  `pageInfo`.
- [ ] T011 [P] [US5] Failing `CAT/src/backend/services/listing-page-map.test.ts` (Redis, clock and the
  build statement faked) — `contracts/page-map.md` §1 – §5:
  key canonicalisation (filter and value order, category ids sorted, `pageSize` 24/48/96, audience
  `anon` / `auth` / `org:<id>` distinct) — FR-013; packed value round trip at millisecond precision,
  a header with another `v` or a size mismatch ⇒ absent; the boundary cap (a 30 000-page listing
  stores 24 999 boundaries; page 25 000 answers `hasMore` and a cursor) — FR-040;
  fresh map read without a build; map older than 10 minutes read **and** one detached rebuild
  started (FR-051);
  **coalescing**: 20 concurrent requests for one cold key in one process run one build, with Redis
  up and with Redis erroring; **lock held elsewhere, no map**: waits ≤ 3 s, uses a map that appears,
  else builds without storing; **limit**: a third concurrent build waits for a slot, and after 5 s
  **page 1 answers the ordinary first page without `pageInfo`** and page N ≥ 2 fails `429
  RATE_LIMITED` with `Retry-After`; a detached rebuild with no free slot is skipped
  (FR-054);
  **corrections** (FR-052): overflow (> 2 × pageSize) rebuilds and re-reads; an empty page N ≥ 2 within
  P rebuilds and answers from the new map; N > P on a map older than 60 s rebuilds once; a second
  trigger within 60 s does not rebuild (a stream of `page=24000` requests builds at most once a
  minute);
  **loss** (FR-053): Redis error ⇒ the 16 MB in-process fallback serves maps this process built, a miss
  builds, `warn` at most once a minute;
  **budget** (FR-054): with the bucket sum at the budget, a built map is not stored in Redis, is served
  from the fallback and warns;
  **shutdown**: after `onClose`, no detached rebuild starts, one in flight is abandoned after 5 s;
  every build runs on a fresh `emFactory` fork, never the request's `em`.
- [ ] T012 [P] [US5] [US6] Failing `BT/contract/catalog/product-list-page.test.ts`: `page=3&limit=24`
  answers `pageInfo` `{ page, pageSize, totalPages, totalItems }`, a cursor continuing after the page
  that the cursor path accepts, `hasMore` = page < totalPages (FR-041); `page` without `limit` uses 24;
  past the end ⇒ `200`, `data: []`, `pageInfo` (FR-043); the refusals of `contracts/storefront-api.md`
  §1, `limit=1` with `page` refused naming `limit` and `sort=name` with `page` naming `page` (FR-040,
  FR-042); `page` with `CATALOG_SEARCH_BACKEND=meilisearch` answers `x-search-backend: postgres`
  (FR-044); a request without `page` answers exactly as before — snapshot of the existing contract
  test's answer (FR-045, SC-006) `[OQ-3]`.
- [ ] T013 [P] [US1] Failing `BT/integration/catalog/listing-page-map.test.ts`: on a 1 000-product
  category in the default order, with a fresh map every product is on exactly one page and pages
  1 … P−1 hold exactly the page size (FR-010, FR-011); after 10 insertions and 10 removals every
  product is still on exactly one page and none exceeds 2 × pageSize (SC-003); a bulk insertion that
  overflows a page triggers the inline rebuild; **after 500 products are unpublished, no page N ≥ 2
  within the new count answers empty and a page past it answers `data: []` with the new `pageInfo`**
  (FR-052, SC-003); an attribute-filtered state (landing shape) and `limit=48` page exactly; page N's
  products equal the cursor path's N-th page on a fresh map; `sort=-createdAt` and no `sort` read the
  same map (FR-012).
- [ ] T014 [US5] Implement `CAT/src/backend/services/listing-page-map.ts` per `contracts/page-map.md`
  (build statement with `row_number()` and `count(*) over ()`, capped; `raw()` keys created in the
  executing expression; packed value, `SET … EX 1800`; soft age 10 minutes; lock `SET NX PX 30000`
  with a token; coalescing map; 2-slot limiter; correction marker `SET NX EX 60`; byte buckets;
  16 MB fallback; `onClose`). T011 green.
- [ ] T015 [US1] [US5] Page mode in `CatalogQueryService.listProducts`
  (`CAT/src/backend/services/catalog-query.service.ts`): with `page`, resolve the map, read between
  the two boundaries **with the plain range predicates on `created_at`** (`contracts/page-map.md` §4),
  `limit 2 × pageSize + 1`, apply the corrections, run the page-side twins and summaries as the cursor
  path does, answer `pageInfo` and the continuation cursor; refuse `page` outside the default order by
  assertion (the route refuses first). T013 green.
- [ ] T016 [US5] `CAT/src/backend/routes.public.ts`: parse `page` and `limit` with
  `productListPageSchema` and the refinement (400 with `details[0].path` `page` or `limit`), add
  `page === undefined` to `useMeili`, pass `page` to the service. T012 green.
- [ ] T017 [US5] `CAT/src/backend/index.ts`: register the page map beside `CatalogQueryService`'s
  registration with the process Redis connection, `emFactory` and an `onClose` hook — outside the
  region spec 214 changed (no new port, no manifest change).
- [ ] T024 [US1] Failing, then green, in `BT/integration/catalog/listing-page-map.test.ts`: a product
  allow-listed to organisation A is counted and paged for A's buyer and for nobody else; A's map key is
  never read for B, `auth` or `anon`; a product off channel C is in no map of C (FR-013; Principles XI,
  XII).
- [ ] T026 [P] Bench `BT/perf/catalog/listing-page-map.bench.ts` on research R-3's corpus (300 000
  products, 168 260 visible in one category): page read at pages 1, 100, 1 000 and last ≤ 20 ms median
  database time; map build ≤ 5 s; record the figures in the PR description (SC-002, FR-050). Runs
  before PR-2 merges.
- [ ] T027 [US5] Docs: `CAT/docs/catalog.md` — `page` and `pageInfo` in *Public surface* (default
  order only, page sizes, exclusions, past-the-end answer, freshness of `totalItems`, the continuation
  cursor, `429` under saturation) and one operator-facing paragraph on what page N tells search
  engines (self-canonical for the plain series, no language alternates, the category's directives on
  every page, never in a sitemap); the Polish page under
  `docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/catalog.md` and its cache entry;
  `pnpm --filter backend run check:docs-translations` (FR-061).
- [ ] T029 [P] Docs: `docs/docs/operations/queue-consumers.md` and its Polish counterpart — the
  catalog's page maps share the queues' Redis, are capped at 64 MB together, expire after 30 minutes,
  never evict jobs (`noeviction`), and what the `warn` lines mean; `check:docs-translations` (FR-061,
  FR-054).
- [ ] T028 Verify PR-2: typecheck, lint, `pnpm --filter backend exec vitest run` on T011 – T013, T024
  (contract and integration against `pnpm run dev:infra:test`), `check:module-docs`,
  `check:release-intent`.

## Phase 4: Pagination control (PR-3) — US2

- [ ] T030 [P] [US2] Failing `SF/test/catalog/pagination-numbered.test.tsx`: numbered mode renders
  `listingPageLinks` with gaps, the current page as text with `aria-current="page"`, previous and next
  with `rel`, page 1's link without `page`, `cursor` never carried, nothing for one page; every link is
  an `<a href>` in the server render (no script needed); **without `mode`** the component renders
  exactly today's cursor control, as `/catalog` and `account/notifications` call it (FR-030, FR-031)
  `[OQ-4]`.
- [ ] T031 [P] [US2] Failing cases in the existing toolbar and filter tests: sort and page-size links,
  filter form, clear links drop `page` as they drop `cursor`; the view switch keeps `page` (FR-032);
  the toolbar's result line shows `25–48` when given page 2 of 24 and `1–{shown}` when not (FR-015).
- [ ] T032 [US2] Implement the numbered mode in `SF/components/Pagination.tsx`, `mode` optional with
  default `'cursor'` (`contracts/listing-pages.md` §4). T030 green.
- [ ] T033 [US2] `SF/components/CatalogToolbar.tsx` (drop `page`; optional first position for the
  result line), `SF/components/FilterPanel.tsx` and `SF/components/mobile/MobileFilterSheet.tsx`
  (drop `page`). T031 green.
- [ ] T034 [P] i18n (EN + PL) in `SF/lib/i18n/messages/commerce.ts` — `commerce.listing.pageSuffix`
  ("{title} – page {page}" / "{title} – strona {page}"), `commerce.listing.pageLink` ("Page {page}" /
  "Strona {page}") — and `SF/lib/i18n/messages/core.ts` — `pagination.previous` ("Previous page" /
  "Poprzednia strona"); `pnpm run check:language` and the storefront hard-coded-string ratchet (FR-060)
  `[OQ-8]`.
- [ ] T035 Designer review (`endora-commerce-designer`) of the numbered control against
  `.claude/skills/ux-laws/SKILL.md`: target size, focus order, contrast, the gap marker, mobile width.
- [ ] T036 Verify PR-3: storefront typecheck, lint, `pnpm --filter storefront run test`.

## Phase 5: Category pages (PR-4) — US1, US4, US6

*Targets `integration/217-sitemap-index` once it has merged a `master` carrying PR-1 – PR-3.*

- [ ] T040 [P] [US1] [US6] Failing `SF/test/catalog/category-pages.test.tsx` (API mocked): `?page=2`
  answers 200 with page 2's products; past the end, an empty page N ≥ 2 (stale map), `?page=2` of an
  empty listing, `?page=0`, `-1`, `1.5`, `abc`, `25001` and a repeated `page` answer not found
  (FR-003) `[OQ-2]`; **the 404 follows the viewer's answer**: a signed-in buyer whose answer has 130
  pages gets page 128, the anonymous answer's 125 pages notwithstanding, and `generateMetadata` never
  calls `notFound`; `?page=1`, `?page=`, `?page=007`, `page`+`cursor` answer one 308 (FR-002);
  `?sort=price&page=3` and `?sort=name&page=3` answer one **307** to the address without `page`
  (US6-2) `[OQ-3]`; `?sort=price` and `?sort=name` render the cursor control and ask without `page`
  (US6-1, FR-012); `?sort=-createdAt&page=2` renders numbered page 2; `readListingPageParam` runs
  before key resolution: a former-spelling key with `?page=01` answers **one** 308 to the effective key
  without `page`, and a key of another language with `?page=01` answers **one 307** (FR-004); a
  `?cursor=` address renders as today (FR-005); the API is asked with `page: 1` for page 1 of a
  numbered state and the address has no `page`; the introduction is read only on page 1 (FR-014);
  `ItemList` positions are absolute and the result line reads `25–48` on page 2 (FR-015); the count
  line shows `pageInfo.totalItems`; an answer without `pageInfo` (older backend, or page 1 under saturation) renders the cursor
  control and today's head.
- [ ] T041 [P] [US4] Failing `SF/test/seo/listing-page-head.test.ts`: the S column and the results of
  `contracts/listing-pages.md` §3 — canonical state pages 1, 2, last; view list; `sort=-createdAt`;
  `limit=48`; one filter; two filters with the SEO setting at both values; channel default robots;
  SEO module off (FR-070); never a `noindex` beside a canonical (SC-001); page N ≥ 2 has no
  `languages` and no `x-default` (FR-022) `[OQ-5]`; title, description and social-preview title
  suffixed after an SEO override (FR-023) `[OQ-8]`; with `resolvePageHead` on the base, the same
  vectors through it with `directives: null` (FR-024).
- [ ] T042 [P] [US4] Failing `SF/test/seo/sitemap-no-page.test.ts`: no entry of the storefront's
  sitemap (spec 217's index and the files it names) carries `page` (FR-027).
- [ ] T043 [US1] `SF/lib/api/catalog.ts`: `page` in `ListProductsQuery`, `pageInfo` in
  `ListProductsResponse` (`contracts/storefront-api.md` §2).
- [ ] T044 [US1] [US6] `SF/app/(catalog)/c/[slug]/page.tsx`: `readListingPageParam` on the raw query
  first; one redirect combining spec 214's key redirect and the normalisation with the merged status;
  ask the listing with `page` (1 for page 1) for numbered states; "not found" in the page body from
  the viewer's answer; content on page 1 only; numbered control (cursor control otherwise and for older
  backends). T040 green.
- [ ] T045 [US4] Page N's head in `SF/app/(catalog)/c/[slug]/page.tsx` `generateMetadata`: S per
  `contracts/listing-pages.md` §3, F as today, the two remaining rows locally or through
  `resolvePageHead` with `directives: null` when it is on the base; suffix after overrides. T041 green.
- [ ] T046 [US4] T042 green (assertion only; no sitemap code change expected — if one is needed, stop
  and report: spec 217 owns the sitemap).
- [ ] T047 [US1] Upgrade note, English and Polish, in `docs/docs/upgrading-an-instance/0.117.0.md`
  and its Polish counterpart: the reference storefront's category pages now page by `?page=N` with
  self-canonical pages under the default order; what crawlers will see; `?cursor=` addresses still
  served; for a custom storefront — send `page` and a page size of 24/48/96, read `pageInfo`, apply
  `readListingPageParam` / `isCanonicalListingState` / `listingPageLinks`, the head through spec 220's
  resolver with S, 404 past the end from the viewer's answer, no paginated address in a sitemap;
  cursor pagination unchanged (FR-061); `check:docs-translations`.
- [ ] T048 Verify PR-4: storefront typecheck, lint, tests; `pnpm --filter backend run
  check:storefront-indexability`; quickstart §2 – §4 on a dev stack.

## Phase 6: Landing pages (PR-5) — US3

*Targets `integration/218-filter-landing-pages` once it carries PR-4 and spec 218's landing route.*

- [ ] T050 [P] [US3] Failing `SF/test/catalog/landing-pages-numbered.test.tsx`: `/c/<key>/<slug>?page=2`
  answers page 2 of the landing listing with canonical `…/<slug>?page=2` and no alternates (FR-020,
  FR-026); the category's `noindex` and canonical override do **not** reach the landing page (FR-025);
  the query form with `page=3` answers spec 218 FR-014's one 308 to `…/<slug>?page=3`; **spec 218
  FR-013's redirects carry the normalised `page`**: a letter-case variant with `?page=007` → one 308 to
  `?page=7`, a slug of another language with `?page=01` → one temporary redirect without `page`
  (US3-5), a former key → one 308 (FR-004); the introduction and footer only on page 1 (FR-014); an
  empty landing version's `?page=2` is not found and its page 1 keeps spec 218 FR-023's head; with
  `filter_landing_pages` off every page number is not found and category pages are unchanged (FR-071).
- [ ] T051 [US3] `SF/app/(catalog)/c/[slug]/[landing]/page.tsx` (spec 218's route): the same page
  handling as T044 (through spec 218's `CategoryListing` if it has extracted it); S for the landing
  page, E from spec 218, P and C absent. T050 green.
- [ ] T049 [US3] Add to `specs/218-filter-landing-pages/spec.md`, beside FR-012, FR-018 and ruling
  OQ-3, a one-line pointer: "Amended for page N ≥ 2 of a canonical state by
  `specs/221-numbered-pagination/` FR-026" (FR-026).
- [ ] T052 [US3] Upgrade-note section (EN + PL) for landing pages; `check:docs-translations`.
- [ ] T053 Verify PR-5: storefront typecheck, lint, tests; `check:storefront-indexability`; quickstart
  §5.

## Phase 7: Close

- [ ] T060 The coordinator files the follow-ups of `plan.md` (OQ-12, research R-13 item 6, the spec
  220 §3c note) as issues.
- [ ] T061 Re-read spec.md against the merged code (`endora-commerce-product-owner`): every FR traced
  below has its test green on `master` after the backend suite ran (D-198).

## Dependencies & execution order

- PR-1 (T001 – T006) first, to `master`.
- PR-2 (T010 – T029) and PR-3 (T030 – T036) in parallel after PR-1, to `master`.
- PR-4 (T040 – T048) after `integration/217-sitemap-index` merges a `master` carrying PR-1 – PR-3.
- PR-5 (T049 – T053) after `integration/218-filter-landing-pages` carries PR-4 and the landing route.
- Inside a phase: tests (T002/T003, T011/T012/T013, T030/T031, T040/T041/T042, T050) before the tasks
  that turn them green.

## Parallel examples

```text
After PR-1:   PR-2 [T011, T012, T013 in parallel → T014 → T015 → T016; T027, T029]   ∥   PR-3 [T030, T031 → T032, T033; T034]
PR-4:         T040 ∥ T041 ∥ T042 → T043 → T044 → T045
```

## Implementation strategy

MVP = PR-1 + PR-2: the API serves numbered pages to any storefront. PR-3 + PR-4 deliver the issue on the
reference storefront for categories with spec 217's train; PR-5 extends it to landing pages with spec
218.

## FR → test map

| FR / SC | Tests |
| --- | --- |
| FR-001 | T003, T040 |
| FR-002 | T003, T040 |
| FR-003 | T003, T040 |
| FR-004 | T040, T050 |
| FR-005 | T040 |
| FR-010, FR-011 | T013 |
| FR-012 | T002, T003, T012, T013, T040 |
| FR-013 | T011, T024 |
| FR-014 | T040, T050 |
| FR-015 | T031, T040 |
| FR-020 | T003, T041, T050 |
| FR-021 | T041 |
| FR-022 | T041, T050 |
| FR-023 | T041 |
| FR-024 | T041 |
| FR-025 | T041, T050 (spec 220's own vectors hold P and C) |
| FR-026 | T049, T050 |
| FR-027 | T042 |
| FR-030, FR-031 | T003, T030 |
| FR-032 | T031 |
| FR-040 | T002, T011, T012 |
| FR-041 | T012 |
| FR-042 | T002, T012 |
| FR-043 | T012 |
| FR-044 | T012 |
| FR-045 | T001, T002, T010, T012 |
| FR-050 | T026 |
| FR-051 | T011, T013 |
| FR-052 | T011, T013 |
| FR-053 | T011 |
| FR-054 | T011, T029 |
| FR-060 | T034 |
| FR-061 | T027, T029, T047, T052 |
| FR-070 | T041 |
| FR-071 | T050 |
| SC-001 | T041 |
| SC-002 | T026 |
| SC-003 | T013 |
| SC-004 | T003 |
| SC-005 | T003, T040 |
| SC-006 | T002, T012 |

## Open-question index (recommendations implemented; a contrary ruling re-opens these tasks)

| Question | Tasks |
| --- | --- |
| OQ-1 `/catalog` — closed, out of scope | none (cursor is the control's default mode, T032) |
| OQ-2 past the end is not found | T003, T040 |
| OQ-3 no page numbers under name and price orders | T002, T003, T012, T015, T040 |
| OQ-4 link set ± 1, ± 2, ± 10ᵏ, first, last | T003, T030 |
| OQ-5 no alternates on page N | T041 |
| OQ-6 — ruled: override decides every page | T041 (spec 220 wires P and C) |
| OQ-7 page map | T011, T013 – T015, T026 |
| OQ-8 suffix wording on title and description | T034, T041 |
| OQ-9 only the default page size is canonical | T003, T041 |
| OQ-10 bases: `master`, 217, 218 | PR-4, PR-5 targets |
| OQ-11 newest-first membership shifts accepted | none (no code) |
| OQ-12 today's cursor cost filed separately | T060 |
| OQ-13 numbers on filtered default-order states | T003, T013 |
