---
description: "Task list for feature 221 — stable numbered pagination with self-canonical pages"
---

# Tasks: Stable numbered pagination with self-canonical pages for category and landing listings

**Input**: `specs/221-numbered-pagination/` — `plan.md`, `spec.md`, `research.md`, `data-model.md`,
`contracts/` (`storefront-api.md`, `listing-pages.md`), `quickstart.md`. **Revised** 2026-12-22
(`OFFSET` + cached count; the page map is withdrawn). Target 0.117.0.

**Tests**: required — Constitution III (TDD, NN). A test task comes before the task it proves and is
seen failing first. Each PR ends with its verification task.

- **[P]**: parallelisable · **[USn]**: user story of spec.md
- Paths: `CON/` = `packages/contracts/src/`, `CAT/` = `packages/modules/catalog/`, `SF/` = `storefront/`,
  `BT/` = `backend/test/`

## Shipping: phases → pull requests

| PR | Tasks | Target | Waits for |
| --- | --- | --- | --- |
| **PR-1** contracts | T001 – T006 | `integration/221-numbered-pagination` | — |
| **PR-2** catalog `page` | T010 – T019 | same | PR-1; #2848 merged in from `master` |
| **PR-3** catalog count | T020 – T029 | same | PR-1; #2848 merged in |
| **PR-4** storefront control | T030 – T036 | same | PR-1 |
| **PR-5** category + `/catalog` pages | T040 – T048 | same | PR-2, PR-3, PR-4 |
| **PR-6** landing pages | T049 – T053 | `integration/218-filter-landing-pages` | 218's landing route; PR-1 – PR-5 in that branch; holds nothing else |

Never the API alone (ruling OQ-10): PR-1 – PR-5 reach `master` together with the integration branch.

---

## PR-1 — Contracts

- [x] T001 [P] Changeset `.changeset/2698-numbered-pagination-contracts.md` (`@endora-commerce/contracts`:
  minor): `page`, `productListPageInfoSchema`, `productCountResponseSchema`, `PRODUCT_LIST_MAX_PAGE`,
  `PRODUCT_LIST_PAGE_MAX_LIMIT`,
  the `listing-pages` helpers.
- [x] T002 [P] [US5] Failing NEW `CON/catalog-product-list-page.test.ts`: `page` accepted for 1 and
  25 000, refused for 0, −1, 1.5, 25 001, a non-number; refused beside `cursor`, `q`, `ids`,
  `changedSince`, `sort` ∈ {name, -name, price, -price}, `minPrice`, `maxPrice`, each with
  `path: ['page']`; accepted with `sort` absent / `relevance` / `-createdAt`, category and attribute
  filters, `limit` 1 – 96; `limit` 97 and 200 with `page` refused with `path: ['limit']` and still
  accepted without `page`; `productListPageInfoSchema` and `productCountResponseSchema` (null allowed)
  round trips; a query without `page` parses to today's object (FR-040, FR-042, FR-045, FR-046, SC-006).
- [x] T003 [P] [US1] [US2] [US3] [US4] [US6] Failing `CON/listing-pages.test.ts` over NEW
  `CON/listing-pages.vectors.ts`: every row of `contracts/listing-pages.md` §2 with its status,
  combined rows included (FR-001 – FR-003, SC-005); `isDefaultListingOrder`, `isNumberedListing`
  (filters, `q`, price bound, orders) (FR-001, FR-012); `isCanonicalListingState` (limit absent / 24 /
  48) (FR-011, FR-020, FR-021); `listingPageLinks` for spec.md US2's examples (FR-030, FR-031); SC-004's
  sweep — totals 1 – 2 000, every 53rd to 25 000, within 10 of 10 000 and 20 000 — ≤ 17 hops, ≤ 14
  links.
- [x] T004 [US5] Implement the additions in `CON/catalog.ts`. T002 green.
- [x] T005 [US1] Implement `CON/listing-pages.ts`; export from `CON/index.ts`. T003 green.
- [x] T006 Verify PR-1: `pnpm run build:packages`; contracts typecheck, lint, test;
  `check:release-intent`.

## PR-2 — Catalog: `page` on the listing

- [x] T010 [P] Changeset `.changeset/2698-numbered-pagination-catalog-page.md`
  (`@endora-commerce/mod-catalog`: minor).
- [x] T011 [P] [US5] Failing `BT/contract/catalog/product-list-page.test.ts`: `page=3&limit=24` answers
  page 3 with `pageInfo { page, pageSize }`, a cursor the cursor path accepts, `hasMore` (FR-041);
  past the end ⇒ `200`, `data: []`, `hasMore: false` (FR-043); with a count cached for the caller's
  audience, a page starting at least one full page beyond it is answered without a product statement;
  with a cached count of 48 at `limit=24` and a listing grown to 49, `page=3` is read and answers the
  new product while `page=4` runs no product statement; with none cached the page is read with no count
  taken (FR-043); the refusals, `limit=97&page=2` naming `limit` (FR-040, FR-042);
  the answer carries the limiter's `x-ratelimit-limit` header (FR-052); with
  `CATALOG_SEARCH_BACKEND=meilisearch` ⇒ `x-search-backend: postgres` (FR-044); a request without
  `page` answers exactly as before (SC-006).
- [x] T012 [P] [US1] Failing `BT/integration/catalog/product-list-page.test.ts`: on a 100-product
  category, pages 1 … 5 of 24 hold positions 1 – 24, 25 – 48, … in the default order and equal the
  cursor walk (FR-010); `sort=-createdAt` and no `sort` give the same pages; a product allow-listed to
  organisation A is on A's pages and on nobody else's (FR-013 for pages); a statement over the 5 s
  limit (forced with `pg_sleep` in a test-only narrowing) fails the request (FR-050).
- [x] T013 [US1] [US5] Page mode in `CatalogQueryService.listProducts`
  (`CAT/src/backend/services/catalog-query.service.ts`): `offset (page − 1) × limit`, `limit + 1`,
  `statement_timeout` 5 s via `set_config(…, true)` in the statement's transaction, page-side checks
  and summaries as the cursor path, `pageInfo`, continuation cursor. T012 green.
- [x] T014 [US5] `CAT/src/backend/routes.public.ts`: parse `page` with `productListPageSchema` and the
  refinement; `page === undefined` in `useMeili`. T011 green.
- [x] T015 [US5] Docs EN + PL: `CAT/docs/catalog.md` — `page`, its refusals, past-the-end, page drift
  (a product added or removed between two page reads repeats or skips one), and what page N tells
  search engines; the Polish page and its cache entry; `check:docs-translations` (FR-061).
- [x] T019 Verify PR-2: typecheck, lint, T011 – T012 against `pnpm run dev:infra:test`,
  `check:module-docs`, `check:release-intent`.

## PR-3 — Catalog: the product count

- [x] T020 [P] Changeset `.changeset/2698-numbered-pagination-catalog-count.md`
  (`@endora-commerce/mod-catalog`: minor).
- [x] T021 [P] [US5] Failing `CAT/src/backend/services/product-count-cache.test.ts` (Redis and the
  count faked): key over channel, language, audience, sorted category ids and sorted filters; audience
  `org:<id>` only for an organisation in the allow-listed set, `auth` otherwise, `anon` for guests
  (FR-013); hit served without a count; 20 concurrent misses in one process run one count (FR-051);
  `EX 300`; a timeout is answered `null` and remembered as unknown with `EX 60`, so a second request
  within the minute runs no count (FR-051); Redis error ⇒ counted, not stored, answered.
- [x] T022 [P] [US5] Failing `BT/contract/catalog/product-count.test.ts`: `GET
  /api/v1/catalog/product-count?filter[category]=…` answers `{ totalItems }` equal to the listing's
  product count; attribute filters narrow it; a non-filterable attribute is refused as the listing
  refuses it; a count over the 5 s limit answers `200 { totalItems: null }` (FR-046, FR-050); the
  answer carries `x-ratelimit-limit` (FR-052).
- [x] T023 [P] [US5] Failing `BT/integration/catalog/product-count.test.ts`: a product allow-listed to
  organisation A is counted for A's buyer and for nobody else; a buyer of organisation B (on no
  allow-list) gets the `auth` count; a product off channel C is not counted on C (FR-013; XI, XII).
- [x] T024 [US5] `countProducts` in `catalog-query.service.ts` (listing narrowing + availability
  `joined(alias)`, 5 s limit) and NEW `CAT/src/backend/services/product-count-cache.ts` (Redis, in-process
  promise map, allow-listed set per channel); register in `CAT/src/backend/index.ts` beside
  `CatalogQueryService`, outside the region spec 214 changes. T021, T023 green.
- [x] T025 [US5] Route `GET /api/v1/catalog/product-count` in `routes.public.ts` with
  `parseListingFilterQuery`. T022 green.
- [x] T026 [P] Re-measure SC-002 on research R-3's corpus (pages 1, 10, 100, last; counts of the 160k
  category and the landing shape) and record the figures in the PR description.
- [x] T027 [US5] Docs EN + PL: the count read in `CAT/docs/catalog.md` (five-minute freshness, `null`,
  audience); `check:docs-translations` (FR-061).
- [x] T029 Verify PR-3: typecheck, lint, T021 – T023, `check:module-docs`, `check:release-intent`.

## PR-4 — Storefront control

- [x] T030 [P] [US2] Failing `SF/test/catalog/pagination-numbered.test.tsx`: numbered mode with
  `totalPages` renders `listingPageLinks` with gaps, the current page with `aria-current`, previous and
  next with `rel`, page 1 without `page`, no `cursor`, nothing for one page; with `totalPages: null`
  renders previous/next only (FR-033); every link an `<a href>` in the server render; without `mode`
  exactly today's cursor control (FR-030, FR-031).
- [x] T031 [P] [US2] Failing cases in the toolbar and filter tests: sort, page-size, filter and clear
  links drop `page`; the view switch keeps it (FR-032); the result line shows `25–48` for page 2 of 24
  (FR-015).
- [x] T032 [US2] Numbered mode in `SF/components/Pagination.tsx` (`mode` optional, default `'cursor'`).
  T030 green.
- [x] T033 [US2] `SF/components/CatalogToolbar.tsx`, `FilterPanel.tsx`, `mobile/MobileFilterSheet.tsx`.
  T031 green.
- [x] T034 [P] i18n EN + PL: `commerce.listing.pageSuffix`, `commerce.listing.pageLink`
  (`commerce.ts`), `pagination.previous` (`core.ts`); `check:language` (FR-060).
- [x] T035 Designer review of the control against `.claude/skills/ux-laws/SKILL.md`.
- [x] T036 Verify PR-4: storefront typecheck, lint, test.

## PR-5 — Category and `/catalog` pages

- [x] T040 [P] [US1] [US3] [US6] Failing `SF/test/catalog/category-pages.test.tsx` (API mocked), for
  `/c/<key>` and `/catalog`: `?page=2` answers 200 with page 2 (FR-010); an empty read for N ≥ 2, junk
  values, `25001` and a repeated `page` answer not found, decided in the body from the viewer's read
  and never in `generateMetadata` (FR-003); **with the count pending or slow (mocked to resolve after
  the page), a page past the end answers HTTP status 404, not 200** — the decision sits outside the
  `Suspense` boundary (FR-003, SC-003); `?page=1`, `?page=`, `?page=007`, `page`+`cursor` → one
  308 (FR-002); `?sort=price&page=3`, `?sort=name&page=3`, `?filter[attr.x]=y&page=3`,
  `/catalog?q=a&page=3` → one 307 without `page`, and those listings render the cursor control
  (US6, FR-012); a former key with `?page=01` → one 308, a key of another language → one 307
  (FR-004); `?cursor=` renders as today (FR-005); introduction on page 1 only (FR-014); `ItemList`
  positions absolute and result line `25–48` (FR-015); the products render while the count is pending,
  and with the count failing or `null` the page shows previous/next (FR-033, SC-003, US1-8); an answer
  without `pageInfo` renders today's page.
- [x] T041 [P] [US4] Failing `SF/test/seo/listing-page-head.test.ts`: S of `contracts/listing-pages.md`
  §3 for category and `/catalog` — canonical pages 1, 2, last; view list; `sort=-createdAt`;
  `limit=48` → bare canonical (FR-021); no alternates for N ≥ 2 (FR-022); suffix after SEO overrides
  (FR-023); with `resolvePageHead` on the base, the same through it with `directives: null` (FR-024);
  channel default robots; SEO module off (FR-070); never `noindex` beside a canonical (SC-001).
- [x] T042 [P] [US4] Failing `SF/test/seo/sitemap-no-page.test.ts`: no sitemap entry carries `page`
  (FR-027). *(Since spec 217 the assertion is in `packages/modules/seo/src/backend/services/sitemap-renderer.test.ts`, and for the landing pages' own sitemap source in `BT/integration/filter_landing_pages/sitemap.test.ts`; the storefront builds no sitemap.)*
- [x] T043 [US1] `SF/lib/api/catalog.ts`: `page`, `pageInfo`, `getProductCount` (Data Cache as the
  listing).
- [x] T044 [US1] `SF/app/(catalog)/c/[slug]/page.tsx` and `SF/app/(catalog)/catalog/page.tsx`:
  `readListingPageParam` first; one merged redirect; page and count read in parallel; the page read
  awaited and the 404 decided before the `Suspense` boundary that awaits the count; introductions page
  1 only. T040 green.
- [x] T045 [US4] Page N's head in both routes' `generateMetadata` (S; suffix). T041 green.
- [x] T046 [US4] T042 green (assertion only; a needed sitemap change stops the task — spec 217 owns it).
- [x] T047 [US1] Upgrade-note section EN + PL in `docs/docs/upgrading-an-instance/0.117.0.md` and its
  Polish counterpart, kept in the integration branch (rule until 0.117.0): what changes for category pages and `/catalog`, what crawlers see, page drift, `page`
  and `product-count` for custom storefronts, cursor unchanged (FR-061).
- [x] T048 Verify PR-5: storefront typecheck, lint, test; `check:storefront-indexability`; quickstart.

## PR-6 — Landing pages

- [X] T049 [US3] Pointer in `specs/218-filter-landing-pages/spec.md` beside FR-012, FR-018 and ruling
  OQ-3: "Amended for page N ≥ 2 of a canonical state by `specs/221-numbered-pagination/` FR-026".
- [X] T050 [P] [US3] Failing `SF/test/filter-landing-pages/landing-pages-numbered.test.tsx`: `?page=2` lists page 2
  with canonical `…/<slug>?page=2` and no alternates (FR-020, FR-026); the category's directives do
  not reach it (FR-025); spec 218 FR-014's redirect with `page=3` → one 308 to `…/<slug>?page=3`;
  FR-013's letter-case variant with `?page=007` → one 308 to `?page=7`, another language's slug with
  `?page=01` → one temporary redirect (FR-004); introduction and footer on page 1 only (FR-014); an
  empty version's `?page=2` answers status 404; `filter_landing_pages` off ⇒ every page not found (FR-071).
- [X] T051 [US3] `SF/app/(catalog)/c/[slug]/[landing]/page.tsx`: the T044 handling (404 before the
  boundary), count with the
  landing's filters, S with E. T050 green.
- [X] T052 [US3] Upgrade-note section EN + PL for landing pages, kept in spec 218's integration branch.
- [X] T053 Verify PR-6: storefront typecheck, lint, test; `check:storefront-indexability`.

## Close

- [ ] T060 Re-read spec.md against the merged code (`endora-commerce-product-owner`); file the
  follow-ups of `plan.md` as issues.

## FR → test map

| FR / SC | Tests |
| --- | --- |
| FR-001 | T003, T040 |
| FR-002 | T003, T040 |
| FR-003 | T003, T040 |
| FR-004 | T040, T050 |
| FR-005 | T040 |
| FR-010 | T012, T040 |
| FR-011 | T003, T041 |
| FR-012 | T003, T040 |
| FR-013 | T012, T021, T023 |
| FR-014 | T040, T050 |
| FR-015 | T031, T040 |
| FR-020 | T003, T041, T050 |
| FR-021 | T003, T041 |
| FR-022 | T041, T050 |
| FR-023 | T041 |
| FR-024 | T041 |
| FR-025 | T050 (category directives: spec 220's own vectors) |
| FR-026 | T049, T050 |
| FR-027 | T042 |
| FR-030, FR-031 | T003, T030 |
| FR-032 | T031 |
| FR-033 | T030, T040 |
| FR-040, FR-042 | T002, T011 |
| FR-041, FR-043, FR-044 | T011 |
| FR-045 | T001, T002, T010, T011, T020 |
| FR-046 | T002, T022 |
| FR-050 | T012, T022 |
| FR-051 | T021 |
| FR-052 | T011, T022 |
| FR-060 | T034 |
| FR-061 | T015, T027, T047, T052 |
| FR-070 | T041 |
| FR-071 | T050 |
| SC-001 | T041 |
| SC-002 | T026 |
| SC-003 | T040 |
| SC-004 | T003 |
| SC-005 | T003, T040 |
| SC-006 | T002, T011 |
