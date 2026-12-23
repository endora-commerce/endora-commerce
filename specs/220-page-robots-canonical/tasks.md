---
description: "Task list for feature 220 — per-page robots and canonical overrides"
---

# Tasks: Per-page robots and canonical overrides for products, categories and CMS pages

**Input**: `specs/220-page-robots-canonical/` — `plan.md`, `spec.md`, `research.md`, `data-model.md`,
`contracts/` (`page-head-resolution.md`, `directives-api.md`, `sitemap-indexability.md`,
`storefront-head.md`, `import-export-columns.md`), `quickstart.md`. Revised 2026-12-22 after the
product-owner review and the review of the pull request.
**Measured against**: `origin/master` `370d2c84a3`; the base `origin/integration/217-sitemap-index`
`8a71e7ad82` (spec 214, none of spec 217's code yet).

**Tests**: required — Constitution III (TDD, NN). Every test task comes **before** the implementation
task it proves and is seen **failing** first. Each PR ends with its verification task: `pnpm run
build:packages`, `pnpm -r run typecheck`, `pnpm -r run lint`, the targeted tests,
`pnpm --filter '!backend' run test` for touched packages, and
`pnpm --filter backend run check:release-intent --since origin/integration/217-sitemap-index` (additions
only).

**Open questions**: none — all ruled 2026-12-22. Tasks a ruling shaped keep its tag (`[OQ-n]`) for
traceability. Constraints C-1 – C-3 are not open.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 noindex, US2 canonical, US3 one rule, US4 editors, US5 bulk,
  US6 off-state)
- Paths: `CON/` = `packages/contracts/src/`, `SEO/` = `packages/modules/seo/`,
  `CAT/` = `packages/modules/catalog/`, `CMS/` = `packages/modules/cms/`,
  `IE/` = `packages/modules/import_export/`, `SF/` = `storefront/`, `BT/` = `backend/test/`

## Shipping: phases → pull requests (all target the integration branch — `plan.md` § Delivery)

| PR | Phase | Waits for |
| --- | --- | --- |
| PR-0 contracts (new files only) | 2 | nothing |
| PR-1 store, resolver, APIs | 3 | PR-0; spec 217's PR-1 on `integration/217-sitemap-index`, merged into this branch |
| PR-1p path page-address lookup | 4 | PR-1 |
| PR-2 product editor | 5 | PR-1 |
| PR-3 SEO screen | 6 | PR-1 |
| PR-4 storefront | 7 | PR-1 |
| PR-5 sitemap step | 8 | PR-1; spec 217's PR-2 on `integration/217-sitemap-index`, merged into this branch |
| PR-6 import/export | 9 | PR-1, PR-2; spec 216 on `master`, merged into this branch |
| PR-7 docs (core) | 10 | PR-1 – PR-4, PR-1p |

Shared file: `SEO/i18n/{en,pl}.json` (PR-1 `directives.*`, PR-2 `directives.productTab.*`, PR-3
`directives.screen.*`).

## Phase 1: Setup

- [ ] T000 Create `integration/220-page-robots-canonical` from `origin/integration/217-sitemap-index`
  (which carries spec 214); every PR targets it. Merge — never rebase — `integration/217-sitemap-index`
  into it when 217's PR-1 and PR-2 land there, and `master` once spec 216 is on it. The merge request
  into `master` follows spec 217's, after the backend suite has run on the branch by `workflow_dispatch`
  (D-198).

## Phase 2: PR-0 — contracts, new files only (US1, US2, US3) — starts at once

- [x] T001 [P] [US3] Write `CON/seo-page-head.vectors.ts` — the 24 rows of `page-head-resolution.md`
  §3a, the rows of §3c (home included), the alternates cases of §2 (one excluded; default excluded ⇒
  no `x-default`; only `x-default` left ⇒ none; nothing excluded ⇒ identity), and `directives: null` ⇒
  identity. `CON/seo-page-head.test.ts` runs them and **fails** (FR-010 – FR-015, FR-017, SC-001,
  SC-002).
- [x] T002 [US3] Implement `resolvePageHead` in `CON/seo-page-head.ts` (pure, no Zod; no other export
  besides its types); T001 passes.
- [x] T003 [P] [US1] [US2] Failing tests `CON/seo-page-directives.test.ts`: the robots token schema;
  `parseSeoCanonicalOverride` for `self`, each identity form, a prefixed and an unprefixed path, and
  each refusal (`https://x/y` and `http://x` ⇒ `malformed`; `//x`, `/\x`, `/a/../b`, `/%2e%2e/x`,
  control character ⇒ `unsafe_path`; `?q`, `#f` ⇒ `has_query`; `/api/x`, `/sitemap.xml` ⇒
  `protected_path`; 2 049 characters ⇒ `too_long`); a path is kept as written; `formatSeoCanonicalOverride`
  round-trips; `seoCanonicalInactiveReasonSchema` carries the `@extensible` marker; the status schema's
  `target` member (FR-002, FR-003). `[OQ-1]`
- [x] T004 [US1] [US2] Implement `CON/seo-page-directives.ts` (values, codec over the path half of
  `url-redirect-matcher.ts`, `storefrontPageDirectivesSchema`, `seoDirectiveStatusSchema`, the reason set,
  event name and payload schema), importing existing exports only. **No existing file is edited**: the
  two files are reached through the `./*` subpath export until PR-1 adds the barrel lines. T003 passes.
- [x] T004a Changeset (`@endora-commerce/contracts`, additions); verification as in the header, with
  `check:release-intent --since` reporting additions only.

## Phase 3: PR-1 — store, resolver, APIs (US1, US2, US3, US4, US6) — after spec 217's PR-1 is merged in

- [x] T004b [US1] [US2] Edits to existing contract files, each test first where one exists: barrel lines
  for PR-0's two files in `CON/index.ts`; `SEO_CANONICAL_INVALID` in `ERROR_CODES` (`CON/errors.ts`) and its
  details; members on `upsertSeoMetaOverrideRequestSchema` (`CON/seo.ts`);
  `SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS` in `CON/storefront-cache-tags.ts`. `check:release-intent --since`
  reports additions only.

### Storage and Commands

- [x] T005 [US1] Scaffold `pnpm --filter backend run migration:new -- --module seo --name
  page_directives`; columns, checks and the one partial index of `data-model.md`; `composer:generate`,
  commit the artefact. Failing first: `BT/integration/seo/page-directives-migration.test.ts` (up adds,
  down removes, a mismatched canonical shape and a `//` path are refused by the check).
- [x] T006 [US4] Failing tests in `SEO/src/backend/commands/seo-meta-override.commands.test.ts`: upsert
  writes `robots` and the canonical columns; audit `before`/`after` carry `robots` and `canonical`
  (`audit-state.md` §1, §5, §6); a row whose fields are all `null` **stays** (today's upsert rule,
  unchanged); the directive event is emitted only when a directive changed, with the pages naming the
  written one among its targets (FR-005).
- [x] T007 [US4] Implement entity fields, `seoMetaOverrideAuditState`, the Command field handling and the
  `SEO_PAGE_DIRECTIVES_CHANGED_EVENT` emission with the reverse lookup; T006 passes.
- [x] T008 [P] [US1] Failing test `SEO/src/backend/services/robots-policy.test.ts`: page tokens map to
  `{ index, follow }`; an unknown stored token throws (as the default does). Then implement.

### Resolver (products, categories, CMS pages, paths)

- [x] T010 [US2] [US3] Failing tests `SEO/src/backend/services/page-directive-resolver.test.ts` with fake
  ports: scope walk (product C×L → C → G; CMS language row); C state for every reason of
  `page-head-resolution.md` §4 for product and CMS identity targets; path targets: active +
  `verified: false`, `target: null` in the prefix's language, `target_language` in every other language
  (prefixed path, unprefixed path on two channels with different default languages), `target_self`,
  `target_redirected`; a target whose **stored** canonical is an override is `target_canonicalised`
  even where that override is itself inactive (one hop);
  `url_redirects` absent ⇒ no redirect check; A ↔ B both inactive; a CMS target that is the page chosen as
  home ⇒ the home address in L, its own directives not consulted; the home CMS page's own status
  `isHome: true` with no effect; excluded versions from P and C only; one owner read per target type per
  call; with `cms` off a CMS target is `target_missing` and `cmsPageReadPort` is not resolved
  (FR-003, FR-012, FR-013, FR-016, FR-018). `[OQ-1]` `[OQ-3]`
- [x] T010a [US2] Failing tests in the same file: category identity targets — every §4 reason,
  reachability through `reachableStorefrontPaths` with `memberOnly` (the #2680 rule), address from 214's
  effective key in L. If 218 PR-1 has not put `catalogCategoryReadPort.reachableStorefrontPaths` on this
  branch, add it here per 218 `contracts/sources-and-events.md` §6 with its `CAT/` test.
  **Done by cherry-picking 218's T007/T008 commit**, then binding `memberOnly` to the #2680 rule
  (`categoryIdsShownInChannel`, `CAT/…/category-channel-scope.ts`) instead of 218's strict membership.
  218's `index.ts` must take the same binding when the two branches meet.
- [x] T011 [US2] [US3] Implement `page-directive-resolver.service.ts` over `catalogProductUrlKeyReadPort`,
  `catalogProductAvailabilityPort`, `cmsPageReadPort`, `settingsReadPort` (`homepage_cms_page_slug`) and
  `catalogCategoryReadPort`, `urlRedirectMapPort` (presence-gated) and `cms` presence (217 T025b's gate);
  wire in `SEO/src/backend/index.ts`. T010 and T010a pass; `check:port-catches`, `check:port-dependencies`
  clean.

### Routes and cache

- [x] T012 [US4] Failing contract tests `BT/contract/seo/admin-meta-directives.test.ts`: `PUT` for a
  category and a CMS page accepts `robots`/`canonical`, refuses each §1 problem and `target_self` /
  `target_missing` with `422 SEO_CANONICAL_INVALID` and the reason; a product `PUT` or `DELETE` is still
  refused by `refuseProductWrite` (`422 VALIDATION_FAILED`, `product_seo_saved_with_product`), with or
  without the new members; the existing `GET` (`{ resolved, sources, override }`) gains
  `override.robots`, `override.canonical` and `directives` with one status per serving channel;
  `catalog:write` enforced (FR-003, FR-004, FR-006, FR-007).
- [x] T013 [US4] Implement the route changes in `SEO/src/backend/routes.ts` and the service members in
  `meta-tag-resolver.service.ts`; T012 passes.
- [x] T014 [US3] Failing contract tests `BT/contract/seo/storefront-directives.test.ts`: the answer on the
  request's channel and language; `404` for an unserved language, a page the channel does not serve (each
  type), an owner module absent; `503 MODULE_DISABLED` with `seo` off; channel isolation — a target on
  another channel is never named (Principle XII) (FR-030, FR-050).
- [x] T015 [US3] Implement `GET /api/v1/storefront/seo/directives/:entityType/:entityId`; T014 passes.
  The route keeps the channel's access rule (`directives-api.md` §4, changed in this PR from `'open'`):
  open, an anonymous caller could read a closed store's canonical target addresses. T014 pins it.
- [x] T016 [P] [US3] Failing test `SEO/src/backend/services/storefront-revalidation.test.ts`: the event drops
  `seo:directives:<type>:<id>` for the written page and every page naming it; then implement (FR-030).
- [x] T017 [P] Add the event to the internal list of `webhook-offered-events.test.ts`.
- [x] T018 [US2] Failing then passing integration test `BT/integration/seo/canonical-key-change.test.ts`
  (SC-004): product A with an identity override to product B; change B's English URL key through the
  catalogue's URL-key write; after the change event, the storefront directives answer for A names B's
  new English path (the path half of SC-004 is T029).

### Admin components, manifest, i18n

- [x] T019 [P] [US4] Failing component tests and implementation of `SEO/src/admin/components/`
  `RobotsSelect.tsx` (four choices + inherit, source badge), `CanonicalTargetField.tsx` (kind switch;
  admin-kit `ProductPicker`, `CategorySelect`, `CmsPagePicker`; path input with the §1 problem shown
  inline; recommends identity), `DirectiveStatusList.tsx` (per channel × language: active / active
  unverified / not active with reason / home), and the shared `canonical has no effect while noindex`
  warning; axe check as the module's other components (FR-004, FR-006, FR-007).
- [x] T020 [P] [US6] `SEO/src/manifest.ts`: `errorCodes` `SEO_CANONICAL_INVALID`; description clause (keep
  217's clause from the base, and 218's if present); `open-seo` keywords. `SEO/i18n/{en,pl}.json` (`directives.*`):
  labels, choices, statuses, reasons, the error sentence, `module.description`,
  `actions.openSeo.keywords`. `SEO/src/backend/manifest.test.ts` updated first (FR-006, FR-051).
- [x] T021 [US6] Failing then passing off-state test `BT/integration/seo/page-directives-off-state.test.ts`:
  `seo` off ⇒ storefront and admin routes `503`, rows untouched; on ⇒ same answers as before (FR-050,
  SC-006 backend half).
- [x] T022 Changeset (`@endora-commerce/contracts`, `seo`): additions, consumer-facing summary
  (`release-intent.md`). Verification as in the header; grep `backend/test/**` for any moved path.

## Phase 4: PR-1p — path page-address lookup (US2) — ruling OQ-1

**One lookup per owner (PR-0 review).** In `catalog` (products, categories) and `cms`,
`SitemapSource.entitiesAtPaths` and `UrlAddressSource.classifyPaths` MUST share **one**
address-to-entity lookup per owner — `classifyPaths` answers from it without the entity id — so the
two can never disagree about whether a path is a live or a former address. Each owner gets a test that
runs both over the same fixture and asserts they agree for a **live** path, a **former** path and an
**unknown** path (T027).

- [x] T027 [P] [US2] Failing tests beside each built-in source — `catalog` products, `catalog` categories,
  `cms`: `entitiesAtPaths` answers `live` with the entity id for a current address in its language,
  `former` for a former key the owner keeps, nothing for another language's spelling, another channel's
  key or an unknown path; availability and audience are ignored; one statement per call; and, per owner,
  `entitiesAtPaths` and `classifyPaths` agree over one fixture for a live, a former and an unknown path
  (one shared lookup, above). `[OQ-1]`
- [x] T028 [US2] Add `entitiesAtPaths?` to `SitemapSource` (`CON/seo-sitemap.ts`, spec 217's file, after
  its PR-1 is on the branch) and implement it in the three sources over the lookups their
  `UrlAddressSource.classifyPaths` already run; T027 passes; `check:release-intent --since` reports an
  addition.
- [x] T029 [US2] Failing then passing tests in `page-directive-resolver.test.ts` and
  `BT/integration/seo/canonical-key-change.test.ts`: a path that is product B's current English address
  on channel 1 is evaluated as B (every §4 reason; `verified: true`, `target` B; `target_self` when it is
  the page's own address); the same stored path on channel 2, held by no page, is active and unverified;
  a page that later takes it there makes it verified with no new save; after B's English key changes the
  path is `former` ⇒ `target_redirected` with `url_redirects` **off** (the path half of SC-004); the
  stored value is never rewritten (read back unchanged, audit unchanged); a source without the member
  leaves its paths unverified; one call per source per evaluation (FR-003, FR-007, FR-016). Then
  implement the resolver's step 3.2 (`page-head-resolution.md` §4) and the editors' "resolves to" label
  in `DirectiveStatusList.tsx` (i18n under `directives.*`, EN + PL). Changeset (`contracts`, `catalog`,
  `cms`, `seo`); verification.
  *Done (PR-1p)*: the T027 tests are database tests and sit in `BT/integration/catalog/` and
  `BT/integration/cms/sitemap-entities-at-paths.test.ts`, building each source directly over the test
  transaction. Categories have no `UrlAddressSource` yet (213 T041b), so their agreement test runs
  against spec 214's `classifyCategoryPaths`, which shares the lookup. Categories and CMS pages keep no
  former key, so their "former" case is a path that is not held. "One statement per call" is checked
  as a statement count that does not grow with the number of items (at most products 3, categories 2,
  cms 2; none for an item the owner cannot hold), because the lookup is the one `classifyPaths` already
  runs.

## Phase 5: PR-2 — product editor (US4, US2)

- [x] T030 [US4] Failing tests `CON/product-scope-model.test.ts`, `CON/product-scoped-values.test.ts`:
  `seo:robots` / `seo:canonical` scope sets (G, C, CL; not emptyable); the save request accepts them,
  refuses `empty`, and refuses `inherit` at Global as for every field (`inherit_at_global`).
- [x] T031 [US4] Implement `SEO_PRODUCT_DIRECTIVE_FIELDS`, scope sets, `FieldPath`, the save schema;
  `check:release-intent --since` reports additions only. `FieldPath` keeps its members after all: two
  port return types read it, and `check:release-intent` refuses the widening
  (`contract-changed-without-deprecation`); neither port carries a directive.
- [x] T032 [US4] Failing tests `SEO/src/backend/services/product-meta-write.test.ts`: `readWithin` /
  `applyWithin` for the two fields at each scope; a §1 problem, a canonical naming the product itself
  (`target_self`) and a missing identity target (`target_missing`) each ⇒ `422 SCOPED_VALUE_INVALID`,
  `field: 'seo:canonical'`, reason `invalid`, message naming the specific reason; a row holding only a
  directive is not deleted; *Index, follow* and `self` at Global are accepted and resolve as no
  directive. Then implement (FR-001, FR-003, FR-004, FR-005).
- [x] T033 [US4] Failing tests in `CAT/src/backend/commands/scoped-values.commands.test.ts`: a save with
  `changes.seo.robots` writes through the port in the save's transaction, one audit entry with
  `seo:robots` before/after; a save whose `seo:canonical` names the product itself is refused as a whole
  (nothing written); `seo` off ⇒ `503`. Then extend `seoChangesOf` (FR-004, FR-005, US6-2). Written as
  `BT/contract/catalog/scoped-values-seo.test.ts` and `scoped-values-seo-off.test.ts` (the Command has no
  co-located test; the behaviour needs the database).
- [x] T034 [P] [US4] Scope overview lists the two fields (`CAT/src/backend/services/scope-overview.service.ts`,
  `CAT/src/admin/lib/scope-overview.ts`), test first.
- [x] T035 [US4] `SeoProductMetaPort.readDirectivesScoped` + `GET /api/v1/admin/seo/meta/product/:entityId`
  carries the two views and the status — contract test first in `BT/contract/seo/`.
- [x] T036 [US4] `SEO/src/admin/zones/ProductSeoSection.tsx`: an *Indexing* group with `RobotsSelect` and
  `CanonicalTargetField` staged through `onStage`, `DirectiveStatusList`, the `noindex` warning from staged
  and resolved values, the self check before staging; component test first (stages, warning shown,
  self refused inline, read-only without write, source shown). i18n `directives.productTab.*` EN + PL.
- [x] T037 Changeset; verification.

## Phase 6: PR-3 — SEO screen (US4)

- [x] T040 [US4] Failing component test for `SEO/src/admin/pages/SeoMetaScopeEditor.tsx`: the *Indexing*
  section per language, save sends `robots`/`canonical`, refusal reason shown, `noindex` warning shown,
  status list rendered (home flagged); the screen is read-only without `catalog:write` (US4
  scenario 4; opened to `catalog:read` by issue #2926). Then implement; i18n
  `directives.screen.*` EN + PL (FR-004, FR-006, FR-007, FR-018).
- [x] T041 Designer review of the section (UX laws skill); changeset; verification.
  Changeset `.changeset/220-seo-screen-indexing.md`; the design review's findings are applied in PR-3.

## Phase 7: PR-4 — storefront: products, categories and CMS pages (US1, US2, US3, US6)

- [x] T050 [US3] Failing `SF/lib/seo/page-head.test.ts`: runs `CON/seo-page-head.vectors.ts` through
  `pageHeadMetadata`; `robots` emitted only when restricting (FR-010, SC-001).
- [x] T051 [US3] Failing `SF/lib/api/seo-directives.test.ts`: `null` when `seo` is absent from the presence
  projection, on `503`, on failure, on `404`; tag and revalidate as `storefront-head.md` (FR-030, FR-031).
- [x] T052 [US3] Implement both; T050, T051 pass.
- [x] T053 [US1] [US2] [US3] Failing head tests for `SF/app/(catalog)/p/[slug]` and `SF/app/(content)/[...slug]`
  — directives `null` ⇒ byte-identical head (SC-002); noindex; active canonical; one language excluded.
  Then wire `generateMetadata` in each. `SF/app/page.tsx` is not touched (FR-018); a test asserts the home
  head is unchanged with directives stored on the home CMS page.
- [x] T054 [US6] Storefront off-state parity (SC-006, storefront half): with `seo` absent from the presence
  projection, the product, CMS and home heads of a fixed address list equal those rendered with no override
  stored.
- [x] T026 [US3] Failing head tests for `SF/app/(catalog)/c/[slug]/page.tsx`: every listing state reads the
  category's P and C (FR-015); directives `null` ⇒ byte-identical head (SC-002). Then wire
  `generateMetadata` (`own` = 214's `resolution.paths`, on the base). If spec 218 PR-9 is on the branch,
  fold `listingMetadata` into the same call (`listingNoindex`) and extend 218's SC-008 fixture with P and
  C (SC-001); otherwise pass `false` and note it for 218.
- [x] T055 Run `check:storefront-indexability`; resolve as `storefront-head.md` says. SC-005: time the
  category's `generateMetadata` with the Data Cache warm, a page with an active override against a
  plain one in paired samples in one process (`SF/test/perf/page-head-directives.test.ts`); p95 of the
  paired differences ≤ 15 ms. The backend's cost on a cache miss is a separate figure with no limit
  (`BT/perf/seo/page-head.bench.ts`). Changeset; verification.
  *Done:* the check reports nothing (8 indexable, 0 findings), so nothing to resolve. SC-005: p95
  of the paired differences 2.5, 1.4 and 3.3 ms over three runs of 2 000 pairs on a loaded 4-core
  machine, their median 0.00 ms; no timed render read the backend. On a cache miss the override adds
  7.7 ms at p50 and 18.1 ms at p95 to the backend's answer (same machine, one run). No
  changeset: only the private `storefront` and backend tests changed (`check:release-intent`, 0
  violations). Storefront tests live under `SF/test/seo/` (`page-head.test.ts`, `seo-directives.test.ts`,
  `page-directives-heads.test.ts`): the storefront's Vitest runs `test/**` only. `listingNoindex` is
  `false` (218 PR-9 not on the base) — for 218 to fold in.

## Phase 8: PR-5 — sitemap step (US1, US2)

- [x] T060 [US1] Failing tests `SEO/src/backend/services/sitemap-indexability.test.ts` per
  `sitemap-indexability.md` §4 — including SC-002's sitemap half (no directive ⇒ every part
  byte-identical) — and the extra case in spec 217's central-pipeline test (FR-020; 217 FR-028). `[OQ-7]`
- [x] T061 [US1] Implement the step at 217's step 4 over the `seoEntityType` member and the `xDefaultPath`
  rule that 217's PR-1 already put on the branch (ruling OQ-7) — this feature adds neither, and the
  built-in sources' values are asserted by 217's own tests. T060 passes.
- [x] T062 [US1] Failing then passing test: a directive write (and a write to a target) marks the matching
  sources' ids on the right channels within 217's entity bound (FR-021).
- [x] T063 Integration test `BT/integration/seo/sitemap-directives.test.ts`: SC-003 fixture (2 channels × 2
  languages, overrides in one language); `seo` docs section "Sitemap" EN + PL (with the translation cache
  entry); changeset; verification.

## Phase 9: PR-6 — import/export (US5)

- [ ] T070 [US5] Failing tests in spec 216's adapter tests (`IE/…/seo-meta.adapter.test.ts`) and the
  products-file tests: the columns of `import-export-columns.md`, each refusal per cell, `INHERIT`, the
  Global reset by neutral values (and `INHERIT` at Global refused), export → import unchanged; the **SEO
  sheet** run is one audited Command undoable as a whole; the **products file** writes per row and offers
  no whole-import undo (216 FR-033) (FR-040). `[OQ-4]`
- [ ] T071 [US5] Implement in 216's adapter and `seo`'s command port; `seo` and import/export docs EN + PL;
  changeset; verification.
- [x] T070a / T071a [US5] *(2026-12-23, on 216's step A seams)* The products file's half, below the file
  adapter: the rows `seo:robots` and `seo:canonical` of `SEO_PRODUCT_FILE_COLUMNS`, their bindings in
  `SEO/src/backend/services/seo-file-columns.ts`, the write port over all value properties, the directive
  handler narrowed to `seo:robots` / `seo:canonical`, the report's sentences; tests there and in
  `BT/integration/catalog/products-import-seo.test.ts`.
  Still open under T070 / T071, on 216's PR-1 step B and PR-3: the products adapter (header, opt-in,
  export order), the SEO sheet with its undo and announcements, and the documentation.

## Phase 10: PR-7 — documentation (core)

- [x] T080 [P] `SEO/docs/seo.md`: the two directives, the decision table in operator terms, the target
  states, paths kept in their language and checked as the page they are the address of, the home page rule, the staleness bounds, the off-state, what a
  custom storefront adds; Polish under `docs/i18n/pl/` with the translation cache entry
  (`module-documentation.md`) (FR-051).
- [x] T081 [P] Upgrade note section (EN + PL) on the release's page under
  `docs/docs/upgrading-an-instance/`: additive, no action needed; custom storefronts: one read and
  `resolvePageHead` per page; what of PR-1p, PR-5, PR-6 the release carries.
- [x] T082 `pnpm run check:language && pnpm run check:naming`; `check:docs-translations`; final changeset
  review.

## FR → test index

| FR | Tests |
| --- | --- |
| FR-001 | T006, T032 |
| FR-002 | T003, T008, T001 (rows 19 – 24 never loosen) |
| FR-003 | T003, T010, T012, T027, T029, T032 |
| FR-004 | T012, T019, T032, T033, T036, T040 |
| FR-005 | T006, T033 |
| FR-006 | T012, T019, T036, T040 |
| FR-007 | T010, T012, T019, T029, T040 |
| FR-010 | T001, T050 |
| FR-011 | T001, T053, T026 |
| FR-012 | T001, T010, T053 |
| FR-013 | T001, T053 |
| FR-014 | T001 (§3d), T053 (middleware untouched) |
| FR-015 | T001, T026 |
| FR-016 | T010, T010a, T029 |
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
| SC-004 | T018 (identity), T029 (path) |
| SC-005 | T055 |
| SC-006 | T021 (backend), T054 (storefront) |
