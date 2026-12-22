---
description: "Task list for feature 220 — per-page robots and canonical overrides"
---

# Tasks: Per-page robots and canonical overrides for products, categories and CMS pages

**Input**: `specs/220-page-robots-canonical/` — `plan.md`, `spec.md`, `research.md`, `data-model.md`,
`contracts/` (`page-head-resolution.md`, `directives-api.md`, `sitemap-indexability.md`,
`storefront-head.md`, `import-export-columns.md`), `quickstart.md`. Revised 2026-12-22 after the
product-owner review.
**Measured against**: `origin/master` `370d2c84a3`; spec 214 at
`origin/integration/214-category-url-keys` `8a71e7ad82`.

**Tests**: required — Constitution III (TDD, NN). Every test task comes **before** the implementation
task it proves and is seen **failing** first. Each PR ends with its verification task: `pnpm run
build:packages`, `pnpm -r run typecheck`, `pnpm -r run lint`, the targeted tests,
`pnpm --filter '!backend' run test` for touched packages, and
`pnpm --filter backend run check:release-intent --since origin/master` (additions only).

**Open questions**: tasks that depend on a recommendation carry its tag (`[OQ-n]`); a ruling that
differs changes only those tasks. Constraints C-1 – C-3 are not open.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 noindex, US2 canonical, US3 one rule, US4 editors, US5 bulk,
  US6 off-state)
- Paths: `CON/` = `packages/contracts/src/`, `SEO/` = `packages/modules/seo/`,
  `CAT/` = `packages/modules/catalog/`, `CMS/` = `packages/modules/cms/`,
  `IE/` = `packages/modules/import_export/`, `SF/` = `storefront/`, `BT/` = `backend/test/`

## Shipping: phases → pull requests (all target the integration branch — `plan.md` § Delivery)

| PR | Phase | Depends on |
| --- | --- | --- |
| PR-1 store, resolver, APIs (products, CMS, paths) | 2 | — |
| PR-1c category targets and category head | 3 | PR-1; spec 214 on `master` |
| PR-2 product editor | 4 | PR-1 |
| PR-3 SEO screen | 5 | PR-1 |
| PR-4 storefront (products, CMS) | 6 | PR-1 |
| PR-5 sitemap step | 7 | PR-1; spec 217 PR-1 + PR-2 on `master` |
| PR-6 import/export | 8 | PR-1, PR-2; spec 216 on `master` |
| PR-7 docs (core) | 9 | PR-1 – PR-4 |

Shared file: `SEO/i18n/{en,pl}.json` (PR-1 `directives.*`, PR-2 `directives.productTab.*`, PR-3
`directives.screen.*`).

## Phase 1: Setup

- [ ] T000 Create `integration/220-page-robots-canonical` from `origin/master`; every PR targets it; it
  is rebased on `master` as 214, 216 and 217 land; the backend suite runs on it by `workflow_dispatch`
  before the merge request into `master` (D-198).

## Phase 2: PR-1 — store, resolver, APIs (US1, US2, US3, US4, US6)

### Contracts

- [ ] T001 [P] [US3] Write `CON/seo-page-head.vectors.ts` — the 24 rows of `page-head-resolution.md`
  §3a, the rows of §3c (home included), the alternates cases of §2 (one excluded; default excluded ⇒
  no `x-default`; only `x-default` left ⇒ none; nothing excluded ⇒ identity), and `directives: null` ⇒
  identity. `CON/seo-page-head.test.ts` runs them and **fails** (FR-010 – FR-015, FR-017, SC-001,
  SC-002).
- [ ] T002 [US3] Implement `resolvePageHead` in `CON/seo-page-head.ts` (pure, no Zod; no other export
  besides its types); T001 passes.
- [ ] T003 [P] [US1] [US2] Failing tests `CON/seo-page-directives.test.ts`: the robots token schema;
  `parseSeoCanonicalOverride` for `self`, each identity form, a prefixed and an unprefixed path, and
  each refusal (`https://x/y` and `http://x` ⇒ `malformed`; `//x`, `/\x`, `/a/../b`, `/%2e%2e/x`,
  control character ⇒ `unsafe_path`; `?q`, `#f` ⇒ `has_query`; `/api/x`, `/sitemap.xml` ⇒
  `protected_path`; 2 049 characters ⇒ `too_long`); a path is kept as written; `formatSeoCanonicalOverride`
  round-trips; `seoCanonicalInactiveReasonSchema` carries the `@extensible` marker (FR-002, FR-003).
  `[OQ-1]`
- [ ] T004 [US1] [US2] Implement `CON/seo-page-directives.ts` (values, codec over the path half of
  `url-redirect-matcher.ts`, `storefrontPageDirectivesSchema`, `seoDirectiveStatusSchema`, the reason set,
  event name and payload schema); members on `upsertSeoMetaOverrideRequestSchema`; `SEO_CANONICAL_INVALID`
  in `ERROR_CODES` (`CON/errors.ts`) and its details; `SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS` in
  `CON/storefront-cache-tags.ts`; exports in `CON/index.ts`. T003 passes; `check:release-intent --since`
  reports additions only.

### Storage and Commands

- [ ] T005 [US1] Scaffold `pnpm --filter backend run migration:new -- --module seo --name
  page_directives`; columns, checks and the one partial index of `data-model.md`; `composer:generate`,
  commit the artefact. Failing first: `BT/integration/seo/page-directives-migration.test.ts` (up adds,
  down removes, a mismatched canonical shape and a `//` path are refused by the check).
- [ ] T006 [US4] Failing tests in `SEO/src/backend/commands/seo-meta-override.commands.test.ts`: upsert
  writes `robots` and the canonical columns; audit `before`/`after` carry `robots` and `canonical`
  (`audit-state.md` §1, §5, §6); a row whose fields are all `null` **stays** (today's upsert rule,
  unchanged); the directive event is emitted only when a directive changed, with the pages naming the
  written one among its targets (FR-005).
- [ ] T007 [US4] Implement entity fields, `seoMetaOverrideAuditState`, the Command field handling and the
  `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` emission with the reverse lookup; T006 passes.
- [ ] T008 [P] [US1] Failing test `SEO/src/backend/services/robots-policy.test.ts`: page tokens map to
  `{ index, follow }`; an unknown stored token throws (as the default does). Then implement.

### Resolver (products, CMS pages, paths)

- [ ] T010 [US2] [US3] Failing tests `SEO/src/backend/services/page-directive-resolver.test.ts` with fake
  ports: scope walk (product C×L → C → G; CMS language row); C state for every reason of
  `page-head-resolution.md` §4 for product and CMS identity targets; path targets: active +
  `verified: false` in the prefix's language, `target_language` in every other language (prefixed path,
  unprefixed path on two channels with different default languages), `target_self`, `target_redirected`;
  `url_redirects` absent ⇒ no redirect check; A ↔ B both inactive; a CMS target that is the page chosen as
  home ⇒ the home address in L, its own directives not consulted; the home CMS page's own status
  `isHome: true` with no effect; excluded versions from P and C only; one owner read per target type per
  call (FR-003, FR-012, FR-013, FR-016, FR-018). `[OQ-1]` `[OQ-3]`
- [ ] T011 [US2] [US3] Implement `page-directive-resolver.service.ts` over `catalogProductUrlKeyReadPort`,
  `catalogProductAvailabilityPort`, `cmsPageReadPort`, `settingsReadPort` (`homepage_cms_page_slug`) and
  `urlRedirectMapPort` (presence-gated); category identity targets answer `target_unavailable` until
  PR-1c; wire in `SEO/src/backend/index.ts`. T010 passes; `check:port-catches`, `check:port-dependencies`
  clean.

### Routes and cache

- [ ] T012 [US4] Failing contract tests `BT/contract/seo/admin-meta-directives.test.ts`: `PUT` for a
  category and a CMS page accepts `robots`/`canonical`, refuses each §1 problem and `target_self` /
  `target_missing` with `422 SEO_CANONICAL_INVALID` and the reason; a product `PUT` or `DELETE` is still
  refused by `refuseProductWrite` (`422 VALIDATION_FAILED`, `product_seo_saved_with_product`), with or
  without the new members; the existing `GET` (`{ resolved, sources, override }`) gains
  `override.robots`, `override.canonical` and `directives` with one status per serving channel;
  `catalog:write` enforced (FR-003, FR-004, FR-006, FR-007).
- [ ] T013 [US4] Implement the route changes in `SEO/src/backend/routes.ts` and the service members in
  `meta-tag-resolver.service.ts`; T012 passes.
- [ ] T014 [US3] Failing contract tests `BT/contract/seo/storefront-directives.test.ts`: the answer on the
  request's channel and language; `404` for an unserved language, a page the channel does not serve (each
  type), an owner module absent; `503 MODULE_DISABLED` with `seo` off; channel isolation — a target on
  another channel is never named (Principle XII) (FR-030, FR-050).
- [ ] T015 [US3] Implement `GET /api/v1/storefront/seo/directives/:entityType/:entityId`; T014 passes.
- [ ] T016 [P] [US3] Failing test `SEO/src/backend/services/storefront-revalidation.test.ts`: the event drops
  `seo:directives:<type>:<id>` for the written page and every page naming it; then implement (FR-030).
- [ ] T017 [P] Add the event to the internal list of `webhook-offered-events.test.ts`.
- [ ] T018 [US2] Failing then passing integration test `BT/integration/seo/canonical-key-change.test.ts`
  (SC-004): product A with an identity override to product B; change B's English URL key through the
  catalogue's URL-key write; after the change event, the storefront directives answer for A names B's
  new English path; with URL redirects on, a **path** override to B's old path becomes
  `target_redirected`.

### Admin components, manifest, i18n

- [ ] T019 [P] [US4] Failing component tests and implementation of `SEO/src/admin/components/`
  `RobotsSelect.tsx` (four choices + inherit, source badge), `CanonicalTargetField.tsx` (kind switch;
  admin-kit `ProductPicker`, `CategorySelect`, `CmsPagePicker`; path input with the §1 problem shown
  inline; recommends identity), `DirectiveStatusList.tsx` (per channel × language: active / active
  unverified / not active with reason / home), and the shared `canonical has no effect while noindex`
  warning; axe check as the module's other components (FR-004, FR-006, FR-007).
- [ ] T020 [P] [US6] `SEO/src/manifest.ts`: `errorCodes` `SEO_CANONICAL_INVALID`; description clause (keep
  217's and 218's clauses if present); `open-seo` keywords. `SEO/i18n/{en,pl}.json` (`directives.*`):
  labels, choices, statuses, reasons, the error sentence, `module.description`,
  `actions.openSeo.keywords`. `SEO/src/backend/manifest.test.ts` updated first (FR-006, FR-051).
- [ ] T021 [US6] Failing then passing off-state test `BT/integration/seo/page-directives-off-state.test.ts`:
  `seo` off ⇒ storefront and admin routes `503`, rows untouched; on ⇒ same answers as before (FR-050,
  SC-006 backend half).
- [ ] T022 Changeset (`@endora-commerce/contracts`, `seo`): additions, consumer-facing summary
  (`release-intent.md`). Verification as in the header; grep `backend/test/**` for any moved path.

## Phase 3: PR-1c — category targets and category head (US2, US3) — after spec 214 is on `master`

- [ ] T025 [US2] Failing tests in `page-directive-resolver.test.ts`: category identity targets — every §4
  reason, reachability through `reachableStorefrontPaths` with `memberOnly` (the #2680 rule), address
  from the effective key in L; a path override equal to the category's own address in L ⇒ `target_self`.
  If 218 PR-1 has not added `catalogCategoryReadPort.reachableStorefrontPaths`, add it here per 218
  `contracts/sources-and-events.md` §6 with its `CAT/` test. Then implement.
- [ ] T026 [US3] Failing head tests for `SF/app/(catalog)/c/[slug]/page.tsx`: every listing state reads the
  category's P and C (FR-015); directives `null` ⇒ byte-identical head (SC-002). Then wire
  `generateMetadata`. If spec 218 PR-9 is on the branch, fold `listingMetadata` into the same call
  (`listingNoindex`) and extend 218's SC-008 fixture with P and C (SC-001); otherwise pass `false` and note
  it for 218. Changeset; verification.

## Phase 4: PR-2 — product editor (US4, US2)

- [ ] T030 [US4] Failing tests `CON/product-scope-model.test.ts`, `CON/product-scoped-values.test.ts`:
  `seo:robots` / `seo:canonical` scope sets (G, C, CL; not emptyable); the save request accepts them,
  refuses `empty`, and refuses `inherit` at Global as for every field (`inherit_at_global`).
- [ ] T031 [US4] Implement `SEO_PRODUCT_DIRECTIVE_FIELDS`, scope sets, `FieldPath`, the save schema;
  `check:release-intent --since` reports additions only.
- [ ] T032 [US4] Failing tests `SEO/src/backend/services/product-meta-write.test.ts`: `readWithin` /
  `applyWithin` for the two fields at each scope; a §1 problem, a canonical naming the product itself
  (`target_self`) and a missing identity target (`target_missing`) each ⇒ `422 SCOPED_VALUE_INVALID`,
  `field: 'seo:canonical'`, reason `invalid`, message naming the specific reason; a row holding only a
  directive is not deleted; *Index, follow* and `self` at Global are accepted and resolve as no
  directive. Then implement (FR-001, FR-003, FR-004, FR-005).
- [ ] T033 [US4] Failing tests in `CAT/src/backend/commands/scoped-values.commands.test.ts`: a save with
  `changes.seo.robots` writes through the port in the save's transaction, one audit entry with
  `seo:robots` before/after; a save whose `seo:canonical` names the product itself is refused as a whole
  (nothing written); `seo` off ⇒ `503`. Then extend `seoChangesOf` (FR-004, FR-005, US6-2).
- [ ] T034 [P] [US4] Scope overview lists the two fields (`CAT/src/backend/services/scope-overview.service.ts`,
  `CAT/src/admin/lib/scope-overview.ts`), test first.
- [ ] T035 [US4] `SeoProductMetaPort.readDirectivesScoped` + `GET /api/v1/admin/seo/meta/product/:entityId`
  carries the two views and the status — contract test first in `BT/contract/seo/`.
- [ ] T036 [US4] `SEO/src/admin/zones/ProductSeoSection.tsx`: an *Indexing* group with `RobotsSelect` and
  `CanonicalTargetField` staged through `onStage`, `DirectiveStatusList`, the `noindex` warning from staged
  and resolved values, the self check before staging; component test first (stages, warning shown,
  self refused inline, read-only without write, source shown). i18n `directives.productTab.*` EN + PL.
- [ ] T037 Changeset; verification.

## Phase 5: PR-3 — SEO screen (US4)

- [ ] T040 [US4] Failing component test for `SEO/src/admin/pages/SeoMetaScopeEditor.tsx`: the *Indexing*
  section per language, save sends `robots`/`canonical`, refusal reason shown, `noindex` warning shown,
  status list rendered (home flagged), read-only without `catalog:write`. Then implement; i18n
  `directives.screen.*` EN + PL (FR-004, FR-006, FR-007, FR-018).
- [ ] T041 Designer review of the section (UX laws skill); changeset; verification.

## Phase 6: PR-4 — storefront, products and CMS pages (US1, US2, US3, US6)

- [ ] T050 [US3] Failing `SF/lib/seo/page-head.test.ts`: runs `CON/seo-page-head.vectors.ts` through
  `pageHeadMetadata`; `robots` emitted only when restricting (FR-010, SC-001).
- [ ] T051 [US3] Failing `SF/lib/api/seo-directives.test.ts`: `null` when `seo` is absent from the presence
  projection, on `503`, on failure, on `404`; tag and revalidate as `storefront-head.md` (FR-030, FR-031).
- [ ] T052 [US3] Implement both; T050, T051 pass.
- [ ] T053 [US1] [US2] [US3] Failing head tests for `SF/app/(catalog)/p/[slug]` and `SF/app/(content)/[...slug]`
  — directives `null` ⇒ byte-identical head (SC-002); noindex; active canonical; one language excluded.
  Then wire `generateMetadata` in each. `SF/app/page.tsx` is not touched (FR-018); a test asserts the home
  head is unchanged with directives stored on the home CMS page.
- [ ] T054 [US6] Storefront off-state parity (SC-006, storefront half): with `seo` absent from the presence
  projection, the product, CMS and home heads of a fixed address list equal those rendered with no override
  stored.
- [ ] T055 Run `check:storefront-indexability`; resolve as `storefront-head.md` says. SC-005 bench
  (`BT/perf/seo/page-head.bench.ts`): p95 delta ≤ 15 ms. Changeset; verification.

## Phase 7: PR-5 — sitemap step (US1, US2)

- [ ] T060 [US1] Failing tests `SEO/src/backend/services/sitemap-indexability.test.ts` per
  `sitemap-indexability.md` §4 — including SC-002's sitemap half (no directive ⇒ every part
  byte-identical) — and the extra case in spec 217's central-pipeline test (FR-020; 217 FR-028). `[OQ-7]`
- [ ] T061 [US1] Add `seoEntityType?` to `SitemapSource` (`CON/seo-sitemap.ts`); implement the step at
  217's step 4; set the member in the catalogue and CMS sources (a test in each module asserts it).
- [ ] T062 [US1] Failing then passing test: a directive write (and a write to a target) marks the matching
  sources' ids on the right channels within 217's entity bound (FR-021).
- [ ] T063 Integration test `BT/integration/seo/sitemap-directives.test.ts`: SC-003 fixture (2 channels × 2
  languages, overrides in one language); `seo` docs section "Sitemap" EN + PL (with the translation cache
  entry); changeset; verification.

## Phase 8: PR-6 — import/export (US5)

- [ ] T070 [US5] Failing tests in spec 216's adapter tests (`IE/…/seo-meta.adapter.test.ts`) and the
  products-file tests: the columns of `import-export-columns.md`, each refusal per cell, `INHERIT`, the
  Global reset by neutral values (and `INHERIT` at Global refused), export → import unchanged; the **SEO
  sheet** run is one audited Command undoable as a whole; the **products file** writes per row and offers
  no whole-import undo (216 FR-033) (FR-040). `[OQ-4]`
- [ ] T071 [US5] Implement in 216's adapter and `seo`'s command port; `seo` and import/export docs EN + PL;
  changeset; verification.

## Phase 9: PR-7 — documentation (core)

- [ ] T080 [P] `SEO/docs/seo.md`: the two directives, the decision table in operator terms, the target
  states, paths kept in their language, the home page rule, the staleness bounds, the off-state, what a
  custom storefront adds; Polish under `docs/i18n/pl/` with the translation cache entry
  (`module-documentation.md`) (FR-051).
- [ ] T081 [P] Upgrade note section (EN + PL) on the release's page under
  `docs/docs/upgrading-an-instance/`: additive, no action needed; custom storefronts: one read and
  `resolvePageHead` per page; what of PR-1c, PR-5, PR-6 the release carries.
- [ ] T082 `pnpm run check:language && pnpm run check:naming`; `check:docs-translations`; final changeset
  review.

## FR → test index

| FR | Tests |
| --- | --- |
| FR-001 | T006, T032 |
| FR-002 | T003, T008, T001 (rows 19 – 24 never loosen) |
| FR-003 | T003, T010, T012, T032 |
| FR-004 | T012, T019, T032, T033, T036, T040 |
| FR-005 | T006, T033 |
| FR-006 | T012, T019, T036, T040 |
| FR-007 | T010, T012, T019, T040 |
| FR-010 | T001, T050 |
| FR-011 | T001, T053, T026 |
| FR-012 | T001, T010, T053 |
| FR-013 | T001, T053 |
| FR-014 | T001 (§3d), T053 (middleware untouched) |
| FR-015 | T001, T026 |
| FR-016 | T010 |
| FR-017 | T001 (§3c), T053 |
| FR-018 | T001 (§3c), T010, T040, T053 |
| FR-020 | T060, T063 |
| FR-021 | T062 |
| FR-030 | T014, T016, T051 |
| FR-031 | T051, T053 |
| FR-040 | T070 |
| FR-050 | T014, T021, T033 |
| FR-051 | T020, T063, T071, T080, T081 |
| SC-001 | T001, T026, T053 |
| SC-002 | T001, T026, T053 (heads); T060 (sitemap) |
| SC-003 | T063 |
| SC-004 | T018 |
| SC-005 | T055 |
| SC-006 | T021 (backend), T054 (storefront) |
