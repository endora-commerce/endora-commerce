---
description: "Task list for feature 216 — bulk import and export of SEO metadata"
---

# Tasks: Bulk import and export of SEO metadata

**Input**: `specs/216-seo-metadata-import-export/` — `spec.md`, `plan.md`, `research.md` (R-1 – R-13),
`data-model.md`, `contracts/` (`products-csv-seo.md`, `seo-meta-sheet.md`, `ports.md`,
`admin-api.md`), `quickstart.md`.
**Measured against**: `origin/master` `fab0206ecc` (review of PR #2685).

**Amendment (2026-12-23, requirements from spec 220)** — spec FR-060 – FR-067, research R-14 – R-17.
Task numbers are stable: amended tasks keep their number and carry a dated note; new tasks are
T108 – T124. PR-1 is delivered in two steps: **step A — the seams** (T108 – T114, with T020 – T023 as
amended), pushable on its own so spec 220's session can build on it, and **step B** — the rest of
PR-1. The products part (PR-1, PR-2, PR-4a) stays complete without the sheet; the owner decides just
before the release what ships.

**Tests**: required — Constitution III (TDD, NN). Every test task is its own task, comes **before**
the implementation task it proves, and must be seen **failing** first; the implementation task names
the test it turns green. Each PR ends with its own verification task.

**Rulings**: Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override
(spec.md § *Rulings*, OQ-1 – OQ-6). Nothing blocks on them; § *Ruling traceability* at the end lists
the tasks each ruling shaped.

**Release gate** (ruling OQ-1, plan.md § *Release gate*): bugs #2687 (the resolver ignores
language-scoped category/CMS rows) and #2688 (the storefront does not render category/CMS SEO
overrides) are fixed in their own standalone PRs first. Releases are lockstep — `version:packages`
consumes every pending changeset — so the gate is a **merge** gate, not a changeset sentence.
**Amendment to OQ-1** (2026-12-17, on the owner's behalf; owner informed): the gate holds PR-3 and
PR-4b (the category/CMS sheet backend and its admin UI) only. PR-3's first task (T051) runs the full
check, including the regression test, and stays the precondition of its review; PR-4b follows PR-3.
PR-1, PR-2 and PR-4a (the products file and its admin UI) may merge and ship on their own, with one
guard: their changesets and docs fragments are worded products-only, so a release carrying them
without the fixes promises no category or CMS page SEO import — checked by T036, T050 and the PR-4a
verification.

**Branching**: each PR below branches from `origin/master` (after the PR it depends on has merged)
and targets `master`. No integration branch: each PR is shippable on its own and off-safe.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 product SEO in, US2 product SEO out / round trip, US3 opt-in
  safety, US4 category/CMS sheet, US5 undo, US6 off-state)
- Paths: `CON/` = `packages/contracts/src/`, `SEO/` = `packages/modules/seo/`,
  `IE/` = `packages/modules/import_export/`, `CAT/` = `packages/modules/catalog/`,
  `CMS/` = `packages/modules/cms/`, `SRCH/` = `packages/modules/search/`, `BT/` = `backend/test/`,
  `PLD/` = `docs/i18n/pl/docusaurus-plugin-content-docs/current/`

## Shipping: phases → pull requests

| PR | Phases | Ships | Depends on |
| --- | --- | --- | --- |
| **PR-1 step A** seams *(2026-12-23)* | 2a, and T020 – T023 of 3 | products column table, `SeoColumnFamily`, `ProductImportCell.field`, `checkCells` + `seo`'s check runner and five bindings, `catalog`'s pure planner + async check step (dry run and run), write through `readWithin` / `applyWithin` + `addSeoAudit`, `seo` in `changedFields`, codes as text. Off-safe alone: no adapter passes `writeSeo`, the grammar still refuses `seo:*` | — |
| **PR-1** product SEO import + opt-in (step B completes it) | 1, 2, 3 | contracts, centre report schema, UTF-8 refusal, profile flag (migration, Commands, API), products grammar, `catalog` import path + hook scopes, adapter opt-in / ignore / off-state, warnings, OQ-4 widening, search skip of seo-only events, docs EN + PL; *(2026-12-23)* adapter batching and table-driven families (T115, T116) | step A |
| **PR-2** product SEO export + round trip | 4 | `seoMetaOverrideReadPort.listProductOverrides`, `catalog` export with `columns`, 500-column refusal, BOM, round-trip tests, docs EN + PL | PR-1 |
| **PR-3** SEO sheet backend | 5 | release-gate check, `cms` `listBySlugs`, `seo` ports, import service, import + revert Commands, `seo_meta_imports` + `seo_meta_import_items`, the change announcement, routes, `seo_meta` adapter, service mapping, docs EN + PL | PR-1 **and the fixes of #2687 and #2688 on `master`** |
| **PR-4a** products admin UI (ungated) | 6a | profile *Allow SEO metadata columns* checkbox, products report warnings, products export column choice and the `422` sentence, docs EN + PL (products-only), designer review | PR-2 |
| **PR-4b** sheet admin UI (gated) | 6b | sheet import UI, Recent imports + undo, palette keywords, docs EN + PL, designer review | PR-3, PR-4a |
| **PR-5** benches, Magento mapping, upgrade note | 7, 8 | perf benches, Magento 2 mapping pages EN + PL, upgrade-note section | PR-1 – PR-4b |

Every PR: its own changeset under `.changeset/` (`minor` for an added capability in 0.x, `patch`
for a fix) naming every package it edits; its own docs fragment in English **and** Polish (the PL
file and its pin in the same PR, `specs/conventions/module-documentation.md`, checked by
`pnpm --filter backend run check:docs-translations`); its own off-state tests for the surface it
adds; and — when it adds a migration, entity, port, error code or manifest edge —
`pnpm --filter backend run composer:generate`, `pnpm --filter backend run manifests:generate` and
`pnpm install --lockfile-only`, with the generated files committed in the same PR.

---

## Phase 2a: PR-1 step A — the seams (2026-12-23, requirements from spec 220)

Runs first, before Phase 1. Content: T108 – T114 below plus T020 – T023 (as amended). Pushed as its
own branch (`feat/216-pr1a-seams`) once T114 passes, so spec 220's session can start on it; it may
merge into `master` alone or as the first commits of PR-1.

- [x] T108 [P] Failing `CON/seo.test.ts` additions (FR-060, `contracts/ports.md` §11.1, §11.3): `SeoFileColumn`; `SEO_PRODUCT_FILE_COLUMNS` holds exactly the five rows of `contracts/products-csv-seo.md` §1a (positions 1–5, `field`, `column` `seo:<field>`, `nullCell: 'empty_value'`, `displayLength` 60 / 160 read from `SEO_TITLE_DISPLAY_LENGTH` / `SEO_DESCRIPTION_DISPLAY_LENGTH`); a type fixture that its element type is `SeoFileColumn`, not a literal tuple (a row added later is no type change); each row's `nullCell` equals the `emptyable` of its family in `PRODUCT_FIELD_SCOPE_SETS`; `SeoColumnFamily` accepts `'seo:anything'`; a `SeoProductMetaWritePort` fixture with `checkCells(input: { cells: SeoProductCellCheck[] }): Promise<SeoCellCheckAnswer[]>`, `code: string`. `CON/catalog.test.ts`: `ProductImportCell.field` accepts every `FieldPath` and `'seo:testOnly'`; `// @ts-expect-error` that `'seo:robots'` is still not a `FieldPath`.
- [x] T109 Implement in `CON/seo.ts` (move `SEO_TITLE_DISPLAY_LENGTH` / `SEO_DESCRIPTION_DISPLAY_LENGTH` here from T004 if T004 has not run yet) and `CON/catalog.ts`. T108 green.
- [x] T110 [P] Failing `SEO/src/backend/services/seo-file-columns.test.ts` (FR-061, FR-062, `contracts/ports.md` §11.2): (a) `checkSeoCells` answers in input order, one outcome per cell, a refused cell carries its code and the others stay `ok`; (b) with an injected **test-only** binding whose `needs` names a page, a batch of 3 000 cells naming pages of the three types calls the lookup exactly once per type (spy) — never per cell — and zero times when no cell needs anything; `facts.pageExists` for an undeclared page throws; (c) 216's five bindings for a product scope: `too_long`, `unsafe_url`, `inherit_at_global` at Global, `empty` accepted, the op returned normalised; for a language scope `inherit` accepted; (d) an unknown `field` ⇒ `not_supported`; (e) every row of `SEO_PRODUCT_FILE_COLUMNS` has a binding, and a binding's `read` defaults to `state[field]`; (f) `seoProductMetaWritePort.checkCells` maps its cells onto the runner (page = the product) and makes no write and no flush.
- [x] T111 Implement `SEO/src/backend/services/seo-file-columns.ts` (`SEO_COLUMN_BINDINGS`, `checkSeoCells`, the types of §11.2; checks share `validateMeta`'s rules rather than copy them), `checkCells` in `SEO/src/backend/services/product-meta-write.ts`, and the `SeoPageExistenceLookup` over `catalogProductReadPort` / `catalogCategoryReadPort` / `cmsPageReadPort` `findByIds` in `SEO/src/backend/index.ts`. T110 green.
- [x] T112 [US1] Failing additions to `CAT/src/backend/services/scoped-values-import.test.ts` and a co-located `catalog-bulk-import.service.test.ts` case (FR-061, FR-062; `contracts/products-csv-seo.md` §2a): with `writeSeo`, `importProducts` over 3 rows calls `checkCells` **once** (spy) with every SEO cell of every row, before any plan or Command, and identically with `dryRun`; `planImport` / `planIntegrationCells` take the answers as data and call no port (their signatures carry no port); a refused cell is `fieldErrors[{ index, column, code }]` with the check's code as text and the row's other cells — SEO and `name` — apply; an accepted cell is written with the normalised op; an `seo:<x>` family absent from `SEO_PRODUCT_FILE_COLUMNS` is `not_supported`; with `seo` absent or without `writeSeo`, `checkCells` is not called and every SEO cell is `not_supported`; no SEO code appears in `ProductScopedWriteResult.refused` (internal result only).
- [x] T113 [US1] Implement the async step in `CAT/src/backend/services/catalog-bulk-import.service.ts` (`importProducts`) and `scoped-values-import.ts` (the answers threaded into the pure planner; SEO refusals in the internal `ScopedImportResult`); `firstDuplicateCell` and friends accept `ProductImportCell`. T112 green.
- [ ] T114 Step A verification and push: `.changeset/2673-seo-metadata-seams.md` (`@endora-commerce/contracts`, `@endora-commerce/mod-seo`, `@endora-commerce/mod-catalog`: minor; products-only wording) if it merges alone; generators; `pnpm run build:packages`, typecheck, lint, the targeted tests of T108 – T113 and T020 – T023; `check:release-intent --since origin/master` (no `contract-changed-without-deprecation`; `FieldPath` unchanged); off-safety: a products file with a `seo:*` header is still refused by the grammar, and no caller passes `writeSeo`; push `feat/216-pr1a-seams` and report the SHA to the coordinator for spec 220's session.

## Phase 1: Setup (PR-1)

- [x] T001 Scaffold the profile migration: `pnpm --filter backend run migration:new -- --module import_export --name import_profile_allow_seo_columns` (lands in `IE/src/migrations/`; do not pick a number or rename the class).
- [x] T002 [P] Add `.changeset/2673-seo-metadata-products-import.md` (`@endora-commerce/contracts`, `@endora-commerce/mod-import-export`, `@endora-commerce/mod-catalog`, `@endora-commerce/mod-seo`, `@endora-commerce/mod-search`: minor) — products file `seo:*` columns, profile *Allow SEO metadata columns* (existing profiles off), `writeSeo` option, the widened product `ogImageUrl` rule, the centre report schema and its warning kinds, the UTF-8 refusal, the resolver's shared display lengths (`mod-seo`), search skipping SEO-only product events (`mod-search`). Worded **products-only**: it names the products file and import profiles, and does not mention the SEO metadata sheet or category / CMS page SEO import. *(step B, 2026-12-23)*: shipped as one file with T037, `.changeset/2673-seo-metadata-products-file.md` (one meaning: the products file).

## Phase 2: Foundational — contracts, the centre report, the profile flag (PR-1)

- [x] T003 [P] Failing `CON/seo.test.ts` additions: `SEO_TITLE_DISPLAY_LENGTH = 60`, `SEO_DESCRIPTION_DISPLAY_LENGTH = 160` (the sheet's constants arrive in PR-3, T054); and `CON/import-export.test.ts`: `importProfileSchema.allowSeoColumns` required boolean, `createImportProfileRequestSchema` defaults it to `false`, the update schema accepts it alone.
- [x] T004 Implement the constants in `CON/seo.ts` and the profile schema members in `CON/import-export.ts`; make `SEO/src/backend/services/meta-tag-resolver.service.ts` import the two display lengths instead of its local `TITLE_MAX` / `DESCRIPTION_MAX`. T003 green.
- [x] T005 [P] Failing `CON/import-export.test.ts` additions for `importExportImportReportSchema` (`contracts/ports.md` §5), products members only: today's `ImportReport` fields; the warning union `unmapped_locale`, `seo_columns_ignored { columns, cells, profileSetting: 'allowSeoColumns' }`, `seo_display_length { column, limit, rows, firstRows ≤ 20 }`; no sheet-only member (`outcomes`, `importId`, `language_not_offered`, `key_differs` arrive in PR-3, T074); and a type fixture that `BulkImportReport['warnings']` is unchanged (no SEO kind).
- [x] T006 Implement `importExportImportReportSchema` in `CON/import-export.ts`; retype `ImportReport` (`IE/src/backend/services/import-export-service.ts`) from it and `AdapterImportReport` (`IE/src/backend/services/adapter.ts`) as `Omit<BulkImportReport, 'warnings'> & { warnings?, truncated? }`. T005 green.
- [x] T007 [P] Failing `CON/product-scoped-values.test.ts` case: `scopedValueChangesSchema.seo.ogImageUrl` accepts `/media/x.jpg`, refuses `//evil.example/x`, `/\evil`, `javascript:…` and `https://user:pw@host/x`.
- [x] T008 Switch it from `httpUrlSchema` to `ogImageUrlSchema` in `CON/product-scoped-values.ts` (keep `httpUrlSchema` exported for its other users). T007 green.
- [x] T009 [P] Failing `CON/catalog.test.ts` type fixture (`satisfies`): `CatalogBulkImportPort.importProducts` accepts `{ dryRun, writeSeo }` and still returns `BulkImportReport`; `exportScopedValues` accepts `{ columns }`; `ScopedValuesExport.globalColumns` optional. *(2026-12-23, requirements from spec 220)*: also `ScopedValuesExport.globalColumns?: Array<{ field: SeoColumnFamily }>` (not `FieldPath`) and the new `seoScopedColumns?` of `contracts/ports.md` §4; a fixture assigning `{ field: 'seo:robots', … }` to both compiles.
- [x] T010 Implement in `CON/catalog.ts` with the doc-block sentence of `contracts/ports.md` §4. T009 green.
- [x] T011 [P] Failing `IE/src/backend/routes.test.ts` additions (FR-027, FR-045), over HTTP (`app.inject` with a raw `Buffer` payload, `content-type: text/csv`) through the module's real parser registration: a body of cp1250-encoded Polish text (`0xB3` for `ł`), and one containing U+FFFD, answer `400 VALIDATION_FAILED` with `details[{ path: 'body' }]` naming the first affected row, for `products` and for a non-products entity; a UTF-8 body with a BOM imports as before.
- [x] T012 Implement: in `IE/src/backend/index.ts` register the `text/csv` parser with `parseAs: 'buffer'` (today `'string'`, which decodes lossily before the route); since `hasContentTypeParser` also reports an inherited parser, remove an inherited `text/csv` parser in this encapsulated context before adding the buffer one instead of skipping; in `IE/src/backend/routes.ts` (`importCsv`) decode with `new TextDecoder('utf-8', { fatal: true })`, then scan for U+FFFD. `_i18n`'s own CSV parser is in its own context and unchanged. T011 green. *(review of #2987, 2026-12-23; spec.md § Rulings)*: the detail carries `code: 'not_utf8'` and `row`, counted as the CSV row (a quoted line break does not start one); U+FFFD is no longer refused, only a strict-decode failure; a JSON body that is not a string is `400`, not `500`; the admin screens (one-step import, products, URL redirects) send the file as its bytes through the kit client and word `not_utf8` in EN and PL (`admin/test/modules/import_export/import-not-utf8.test.tsx`). The products export's SEO read (`seoMetaOverrideReadPort`) pages by the `(entity_type, entity_id)` index instead of sorting every row per page.
- [x] T013 [US3] Failing `BT/integration/import_export/import-profile-allow-seo-migration.test.ts`: after the migration every existing profile reads `allow_seo_columns = false`; `down()` drops the column.
- [x] T014 [US3] Implement the migration from T001 (`alter table import_profiles add column allow_seo_columns boolean not null default false`); add `allowSeoColumns` to `IE/src/backend/entities/import-profile.entity.ts` (`OptionalProps`). T013 green.
- [x] T015 [US3] Failing additions to `IE/src/backend/routes.test.ts` and `BT/contract/import_export/import-profiles.contract.test.ts`: create/patch accept `allowSeoColumns`, GET answers it, default `false`; `import_profile.update` toggling it writes one audit entry whose before/after carry `allowSeoColumns` and nothing else changed (FR-012).
- [x] T016 [US3] Implement in `IE/src/backend/commands/import-profile.commands.ts` (`auditStateOf`, create/update inputs) and `IE/src/backend/services/import-profile.service.ts`. T015 green.
- [x] T017 Run `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`; commit the migrations registry.

## Phase 3: Product SEO import — US1, US3, US6 (PR-1)

**Grammar (`import_export`)**

- [x] T018 [P] [US1] Failing `IE/src/backend/services/adapters/products-csv-grammar.test.ts` (new, co-located): `seo:title`, `seo:title@pl_retail`, `seo:title@pl_retail/pl-PL`, `seo:ogImageUrl[pl_PL]`, `seo:description[pl_PL|magento_de]` parse as scoped/locale text columns (`guarded: true`); `seo:robots`, `seo:canonical`, `robots`, `canonical` are file errors; `seo:title@unknown` and a language the channel lacks are file errors; `seo:title@PL_RETAIL/pl-pl` and `seo:title@pl_retail/pl-PL` are a duplicate. *(2026-12-23, requirements from spec 220)*: the `seo:` families the grammar accepts are derived from `SEO_PRODUCT_FILE_COLUMNS` (FR-060): with an injected table holding an extra test-only row `seo:testOnly`, that family parses as a guarded text column at every scope with no other change; with the shipped table `seo:robots` / `seo:canonical` stay file errors until spec 220's PR-6 adds their rows.
- [x] T019 [US1] Extend `FIELD` in `IE/src/backend/services/adapters/products-csv-grammar.ts` with `seo:(title|description|ogTitle|ogDescription|ogImageUrl)`; `isGuardedField` in `products.adapter.ts` treats `seo:*` as text. T018 green. *(2026-12-23, requirements from spec 220)*: build the family pattern and `isGuardedField` from the table (injectable, default `SEO_PRODUCT_FILE_COLUMNS`), never a literal list of five.

**Writer (`catalog`)**

- [x] T020 [US1] Failing `CAT/src/backend/services/scoped-values-import.test.ts` additions (pure planning): path `import` + `writeSeo` accepts `seo:<field>` cells at G, C, CL; without `writeSeo` (and on path `connector` always) each is `not_supported` (FR-013); over-long values, `INHERIT` at Global and an unsafe image URL are refused per cell with the save's codes (`invalid`, `inherit_at_global`); a channel the product is not in is `SCOPE_INVALID`; a cell equal to the stored own value plans nothing (FR-006); `importHookScopes` puts `seo:<field>` in each scope's `after` and `seo` in `changedFields`, as the save's hook data does (`CAT/src/backend/commands/scoped-values.commands.ts`). *(2026-12-23, requirements from spec 220)*: part of **PR-1 step A**. The SEO branch recognises exactly the families of `SEO_PRODUCT_FILE_COLUMNS`; `planImport` / `planIntegrationCells` stay **pure** — the value checks are not theirs but the async step's (T112), whose answers they receive; the per-cell codes are the check's (`too_long`, `unsafe_url`, `inherit_at_global`) instead of `invalid`; `SCOPE_INVALID` stays the planner's.
- [x] T021 [US1] Implement in `CAT/src/backend/services/scoped-values-import.ts`: `cellChanges` maps `seo:<field>` → `{ seo: { <field>: value } }` when allowed; SEO changes collected per scope beside the plans (`PlannedIntegration.seo`); `planImport` / `planIntegrationCells` take `writeSeo`; `importHookScopes` carries the SEO cells. T020 green. *(2026-12-23, requirements from spec 220)*: SEO cells bypass `scopedValueChangesSchema` / `planScopedSave` (no `seo` member is needed there for later columns); the per-scope SEO changes are keyed by the table's `field`.
- [x] T022 [US1] Failing `BT/integration/catalog/products-import-seo.test.ts`: one row with SEO and `name` cells at three scopes ⇒ one `product.scoped_values.import` audit entry with `seo:title@G`, `seo:title@CL:<id>/pl-PL` before/after and `changedFields` ⊇ `['name','seo']`; one `product.updated.v1` naming `seo`; a registered field rule / command hook receives the SEO cells (FR-005); `NULL` stores `''`, `INHERIT` removes; an unsafe image URL refuses that cell and the `name` cell applies; an SEO-only row equal to stored ⇒ no audit entry, no event, no version bump; dry run validates the same and writes nothing; `seo` switched off between parse and Command ⇒ SEO cells `not_supported`, the rest applies. *(2026-12-23, requirements from spec 220)*: part of PR-1 step A. Add: a too-long `seo:title` and a valid `seo:description` in one row ⇒ the title cell is a field error `too_long` (text) and the description and `name` cells are written; the dry run reports the same.
- [x] T023 [US1] Implement in `runScopedImport` / `planScopedImport` (`CAT/src/backend/services/scoped-values-import.ts`) and `importProducts` (`CAT/src/backend/services/catalog-bulk-import.service.ts`): presence probe, `seoProductMetaWritePort.readWithin`, drop unchanged, `applyWithin` on the Command's `em`, the save's `addSeoAudit` keys (extract it from `scoped-values.commands.ts` into a shared helper rather than copying), `seo` in `changedFields`; wire the write port into `ScopedImportDeps` in `CAT/src/backend/index.ts`; extend the `seoProductMetaWritePort` `refuses-without` sentence in `CAT/src/manifest.ts` (`contracts/ports.md` §9). T022 green. *(2026-12-23, requirements from spec 220)*: part of PR-1 step A. `changedFields` names `seo`; the write uses `readWithin` / `applyWithin` and the extracted `addSeoAudit`, keyed by the table's `field` (no `SeoProductMetaField`-only record in the helper's signature, so later columns pass through).

**Search (`search`)**

- [x] T024 [P] [US1] Failing `SRCH/src/backend/services/search-event-subscriber.test.ts` additions (FR-047): `product.updated.v1` with `changedFields: ['seo']` queues no re-index; with `['seo','name']`, with no `changedFields`, or any other set, it re-indexes as today. *(2026-12-23, OQ-7 ruled B)*: done in PR-1 step A; the cases are `['seo']`, `['seo','seo:title']` and `['seo:robots']` skipped, any other field, no `changedFields` or `[]` re-indexed.
- [x] T025 [US1] Implement the skip in `SRCH/src/backend/services/search-event-subscriber.ts`. T024 green. *(2026-12-23, OQ-7 ruled B)*: done in PR-1 step A as `isSeoOnlyProductChange` (every field `seo` or `seo:<field>`), called by `onProductUpdated`.

**Adapter (`import_export`)**

- [x] T026 [US3] Failing `IE/src/backend/services/adapters/products.adapter.test.ts` additions: profile without `allowSeoColumns` ⇒ SEO cells never reach the port (spy), the report carries one `seo_columns_ignored` with the column names, the non-empty cell count and `profileSetting: 'allowSeoColumns'`, the other columns apply; ignored SEO headers are still validated (an unknown channel in one refuses the file); with it ⇒ cells reach `importProducts` with `writeSeo: true`; `cellCounts` include SEO columns (FR-007). *(2026-12-23, requirements from spec 220)*: the dropped and counted columns are exactly the table's families — with the injected test-only row of T018, its cells are dropped and counted too (FR-067).
- [x] T027 [US1] Failing additions to the same file: `seo_display_length` per column for titles > 60 and descriptions > 160 (`firstRows` ≤ 20, spreadsheet numbering), not for ignored columns, never a refusal (FR-004).
- [x] T028 [US6] Failing additions to the same file (FR-040): `seo` not present + profile **without** `allowSeoColumns` ⇒ the columns are ignored with the same `seo_columns_ignored` warning and the rest imports (a nightly sync survives `seo` being off); `seo` not present + profile **with** it ⇒ `ProductsFileError` naming each SEO column with "SEO is switched off"; a header without SEO columns imports as before either way.
- [x] T029 [US1] Implement T026–T028 in `IE/src/backend/services/adapters/products.adapter.ts` (presence via `effectiveState.isPresent('seo')` before parsing; validate, then drop the columns for the ignore case; pass `writeSeo`; warnings on `AdapterImportReport`). PR-1 resolves no `seo` port from `import_export`, so the presence check is a module-id probe and no manifest edge is added yet (the edges arrive with their ports in T073). T026–T028 green. *(2026-12-23, requirements from spec 220)*: every SEO decision reads the table (T116 holds it).
- [x] T115 [US1] *(2026-12-23, requirements from spec 220)* Failing additions to `IE/src/backend/services/adapters/products.adapter.test.ts` (FR-062, FR-060, FR-067): the adapter hands rows to `importProducts` in calls of at most 1 000 rows (a 2 500-row file ⇒ 3 calls, spy), on the dry run alike; every error and field error lands on its own file row; with the injected test-only table row of T018 its column is validated by the header grammar, guarded, counted in `cellCounts`, warned by `displayLength` when set, dropped with `seo_columns_ignored` without `allowSeoColumns`, refused while `seo` is off through an opted-in profile, and handed on with `writeSeo` otherwise — with no change outside the table.
- [x] T116 [US1] Implement the batching and the table-driven SEO handling in `IE/src/backend/services/adapters/products.adapter.ts` (the table injectable, default `SEO_PRODUCT_FILE_COLUMNS`). T115 green.
- [x] T030 [US1] Failing `IE/src/backend/services/import-export-service.test.ts` additions: the service passes the adapter's `warnings` through to `ImportReport` unchanged in kind, and the response validates against `importExportImportReportSchema`.
- [x] T031 [US1] Implement in `import-export-service.ts`. T030 green.
- [x] T032 [P] [US1] Contract test `BT/contract/import_export/products-import-seo.contract.test.ts`: `POST /api/v1/admin/import/products?profileId=&dryRun=` end to end for the four profile/presence rows of `contracts/products-csv-seo.md` §3, Polish `Accept-Language` sentence of the file error; a **narrowed administrator** (spec 202) is answered `403` for a file with `seo:*` columns (FR-046). *(step B, 2026-12-23)*: the off-state refusal is `VALIDATION_FAILED`, whose message and details the platform never localises (`error-envelope.ts`); the test pins the English header issues of `contracts/products-csv-seo.md` §3 instead of a Polish sentence. Coordinator ruling (2026-12-23): the refusal stays English; each issue carries `code: 'seo_switched_off'` and its `column`, and the import screen words it in the operator's language (`error.seoSwitchedOff`, EN + PL), held by `admin/test/modules/import_export/products-import-seo-off.test.tsx`.
- [x] T033 [P] [US3] Regression test: `catalogProductCommandPort.applyScopedValues` with `seo:title` cells still answers `not_supported` per cell (`BT/contract/catalog/product-command-port-seo-refused.test.ts`).
- [x] T034 [P] i18n: `IE/i18n/{en,pl}.json` — warning sentences (`seo_columns_ignored` naming the profile setting, `seo_display_length`), the off-state file error, the UTF-8 refusal; `pnpm run check:language`.
- [x] T035 [P] Docs (English and Polish together): `IE/docs/import_export.md` § *The products import* — SEO columns, the profile choice, warnings, off state, UTF-8 — and the same section of `PLD/modules/import_export.md` with its pin; `check:docs-translations`. Worded **products-only** (no sheet, no category or CMS page SEO import; ruling OQ-1 as amended).
- [ ] T036 PR-1 verification: `pnpm run build:packages`; `pnpm -r run typecheck`; `pnpm -r run lint`; `pnpm --filter backend run test:unit:fast`; targeted `vitest run` of every test above plus the existing `products.adapter.test.ts`, `scoped-values-import*.test.ts`, `scoped-values.commands*.test.ts`, `search-event-subscriber*.test.ts`; `pnpm --filter '!backend' run test` for `contracts`, `mod-import-export`, `mod-catalog`, `mod-seo`, `mod-search`; `pnpm run check:naming && pnpm run check:language`; `check:module-boundary`, `check:port-dependencies`, `check:release-intent`, `check:docs-translations`; generators produce no diff; grep `BT/**` for any path this PR moved; **products-only wording check** (ruling OQ-1 as amended): the PR's changesets and English and Polish docs fragments promise no category or CMS page SEO import and do not mention the SEO metadata sheet — `grep -niE 'categor|cms|seo_meta|sheet|kategor|arkusz'` over the PR's `.changeset/` files and docs diff, every hit reviewed and recorded in the PR body. *(2026-12-23, requirements from spec 220)*: also the tests of T115, T116 and of step A (T108 – T113) on the final branch; `check:release-intent` shows no `FieldPath` change.

## Phase 4: Product SEO export and round trip — US2 (PR-2)

- [x] T037 [P] Add `.changeset/2673-seo-metadata-products-export.md` (`@endora-commerce/contracts`, `@endora-commerce/mod-seo`, `@endora-commerce/mod-catalog`, `@endora-commerce/mod-import-export`: minor) — the products export's SEO columns, `columns` option, column limit and BOM; worded **products-only**, as T002. *(step B, 2026-12-23)*: folded into `.changeset/2673-seo-metadata-products-file.md` with T002.
- [x] T038 [P] [US2] Failing `CON/seo.test.ts` type fixture for `SeoMetaOverrideReadPort` with `listProductOverrides` only (`Container name:` marker; `exportSheetRows` arrives in PR-3, T058) and `SeoProductOverrideRow`. *(2026-12-23, requirements from spec 220)*: `SeoProductOverrideRow.values: Readonly<Record<string, SeoProductMetaOwnValue>>` (`contracts/ports.md` §1), not a record closed to the five fields.
- [x] T039 [US2] Implement the interface in `CON/seo.ts` (`contracts/ports.md` §1). T038 green.
- [x] T040 [US2] Failing `SEO/src/backend/services/seo-meta-override-read.test.ts`: `listProductOverrides` pages by cursor in (productId, channelId, languageCode) order, own values as `{ own }` / `{ own: { empty: true } }`, never category rows; registered with `providePort` and gated (owner off ⇒ `ModuleDisabledError`). *(2026-12-23, requirements from spec 220)*: every stored product row is listed, one holding none of the five values included (`values: {}`), its values keyed by the projection keys of `seoMetaOverrideAuditState` (FR-064).
- [x] T041 [US2] Implement `SEO/src/backend/services/seo-meta-override-read.ts` (`listProductOverrides`) and `ctx.di.providePort('seoMetaOverrideReadPort', …)` in `SEO/src/backend/index.ts`. T040 green.
- [x] T042 [US2] Failing `BT/integration/catalog/products-export-seo.test.ts`: `exportScopedValues` with `seo` present returns `globalColumns` for Global SEO values and scoped SEO columns in rank order; orphans (channel left, language dropped) excluded (FR-016); `columns: 'catalog'` returns no SEO column, `columns: 'seo'` only SEO columns; with `seo` absent no SEO column and the read port is not resolved. *(2026-12-23, requirements from spec 220)*: scoped SEO columns arrive in `seoScopedColumns`, never in `columns`; both SEO members ordered by table position.
- [x] T043 [US2] Implement in `CAT/src/backend/services/catalog-bulk-import.service.ts` (presence probe, `lazyPort` read in pages, the existing orphan filter, `RANK` extended with the five SEO fields after the catalog fields, the `columns` option); declare `seoMetaOverrideReadPort` `degrades-without` in `CAT/src/manifest.ts`. T042 green. *(2026-12-23, requirements from spec 220)*: drop the `RANK` extension: SEO columns go to `globalColumns` / `seoScopedColumns` ordered by `SEO_PRODUCT_FILE_COLUMNS` position, and only for values whose `field` has a row there; a row holding only other values yields no column and no error.
- [x] T117 [US2] *(2026-12-23, requirements from spec 220)* Failing co-located `CAT/src/backend/services/catalog-bulk-import.service.test.ts` export cases (FR-060, FR-064), fake `seoMetaOverrideReadPort` and an injected table: `globalColumns` / `seoScopedColumns` come from the table in position order and SEO never enters `columns`; a row whose values have no table row yields no column, no cell and no error; a row with `values: {}` is harmless; with a test-only table row its values are exported with no other change; `{ own: { empty: true } }` ⇒ `{ kind: 'empty' }`, `{ own: text }` ⇒ text as stored. Turned green by T043 (as amended).
- [x] T044 [US2] Failing `IE/src/backend/services/adapters/products.adapter.test.ts` additions (FR-015, FR-018): `exportTable` writes Global SEO columns after the fixed header, then scoped ones; `NULL` for `''`; **an empty cell in a Global SEO column** where the product holds no Global value, `INHERIT` in a scoped column; formula guard on a value starting with `=` / `-`; `columns=seo` writes `sku` + SEO columns; `all` throws `IMPORT_EXPORT_TOO_MANY_COLUMNS { columns, limit: 500 }` only when the catalog columns are ≤ 500 and the SEO columns take the total past 500; `seo` throws above 500; **`catalog` never throws**, and `all` with more than 500 catalog columns does not throw either (today's behaviour); the file starts with a UTF-8 BOM. **Update the existing consumers of the products export's header and bytes in the same task** (they run only nightly, D-198, so a PR would not see them red): `backend/test/contract/import_export/products.test.ts` (first header cell `'id'`, every later column containing `@` — strip the BOM, allow Global `seo:*` columns), `backend/test/integration/catalog/bulk-import-scoped-status.test.ts` (splits the raw body), and every other hit of `grep -rlnE "export/[a-z_]+\.csv|products\.csv" backend/test` — today also `contract/catalog/product-content-exclusions.contract.test.ts`, `integration/import_export/{products-csv-roundtrip,entity-permissions}.test.ts`, `integration/product_visibility_rules/{other-admin-reads,off-state.other-admin-reads,sc-009-surfaces}.test.ts` — reviewed and adapted where they read the first header cell or the raw bytes; run them targeted with `TEST_DATABASE_URL`. *(2026-12-23, requirements from spec 220)*: column order per `contracts/products-csv-seo.md` §6 as amended: fixed, Global SEO, `catalog`'s scoped columns, then `seoScopedColumns`. *(Ruling 2026-12-23, option A)*: the default export is `catalog`, byte for byte unchanged; `all` / `seo` carry the SEO columns and the BOM — held by `products.adapter.test.ts` and `BT/integration/import_export/products-export-default-bytes.test.ts`; the consumer tests of the default export keep their master assertions.
- [x] T045 [US2] Implement in `products.adapter.ts`, `IE/src/backend/routes.ts` (`columns` query for `products` only — other entities ignore it, as the route ignores every query today; BOM via `exportByteOrderMark`) and `IE/src/manifest.ts` (`IMPORT_EXPORT_TOO_MANY_COLUMNS`, `422`, sentences in `IE/i18n/{en,pl}.json`). T044 green, and the updated consumer tests of T044 green.
- [x] T046 [US2] Round-trip test `BT/integration/import_export/products-seo-round-trip.test.ts` (SC-002 shape at fixture scale): products with and without a Global SEO value, export → import unchanged through an opted-in profile and through a non-opted profile ⇒ `imported: 0`, no audit entry, no `product.updated.v1`; a fixture whose SEO columns take `all` past 500 answers `422` on `all` and round-trips on `catalog` + `seo` separately; a fixture with more than 500 catalog columns answers `200` on `columns=catalog` and on `all` (no new refusal). *(2026-12-23, requirements from spec 220)*: add (FR-064): a product scope whose override holds only a value the file has no column for — on 216's base, a co-located `catalog` unit test with a reduced table without `ogImageUrl` and a fake read port answering `{ ogImageUrl: … }` only — exports no cell and re-imports with no write; and in this integration test, a product Global override holding only `ogImageUrl` round-trips with `imported: 0`, no audit entry, the stored value intact. *(step B, 2026-12-23)*: the 500-column cases are held at unit level in `products.adapter.test.ts` (T044); no Postgres fixture of 490 scoped catalog columns.
- [x] T047 [P] [US6] Off-state test `BT/integration/import_export/products-seo-off-state.test.ts`: `seo` off ⇒ export without SEO columns, `columns=seo` `400`; import with SEO header through a non-opted profile `200` with `seo_columns_ignored`, through an opted-in profile `400`; back on ⇒ export unchanged from before (SC-006).
- [x] T048 [P] Contract test addition to `BT/contract/import_export/products-import-seo.contract.test.ts`: a narrowed administrator is answered `403` on `GET …/export/products.csv` (FR-046).
- [x] T049 [P] Docs (English and Polish together): `IE/docs/import_export.md` § *Export* — SEO columns, the Global empty cell, `columns`, the 500-column refusal, BOM, slicing a file over 10 MiB — and `PLD/modules/import_export.md`; `check:docs-translations`. Worded **products-only** (no sheet, no category or CMS page SEO import; ruling OQ-1 as amended). *(Ruling 2026-12-23)*: the docs name `?columns=` until PR-4a offers the choice.
- [ ] T050 Generators + `pnpm install --lockfile-only`; PR-2 verification as T036, including its products-only wording check. *(2026-12-23, requirements from spec 220)*: also T117; the round trip of T046 as amended.

## Phase 5: SEO sheet backend — US4, US5, US6 (PR-3, release-gated)

- [X] T051 **Precondition of PR-3 — release-gate check** (ruling OQ-1 as amended: the gate holds PR-3 and PR-4b only; plan.md § *Release gate*). Open PR-3 as draft and keep it draft until all pass; record the results in the PR body:
  (a) `gh issue view 2687 --json state,closedByPullRequestsReferences` and the same for 2688 — both
  `CLOSED` by merged PRs; (b) each fixing merge commit is an ancestor of PR-3's base
  (`git merge-base --is-ancestor <sha> origin/master`); (c) a regression test added to
  `BT/contract/seo/seo-meta-resolve-after-put.contract.test.ts`: a category override written with the
  SEO editor's `PUT /api/v1/admin/seo/meta/category/:id` with a language is the admin's resolved
  value (`sources.title = 'set'`) — it fails on a base without #2687's fix and passes with it (the
  import-based assertion of the same is in T076); (d) read what #2688 ships — a domain event or a cache-tag invalidation — and
  record it in T064 and T065 before either is started.
- [X] T052 Scaffold: `pnpm --filter backend run migration:new -- --module seo --name seo_meta_imports`.
- [ ] T053 [P] Add `.changeset/2673-seo-metadata-sheet.md` (`@endora-commerce/contracts`, `@endora-commerce/mod-seo`, `@endora-commerce/mod-import-export`, `@endora-commerce/mod-cms`: minor).

**Contracts and the `cms` port**

- [X] T054 [P] [US4] Failing `CON/seo.test.ts` additions: `SEO_META_SHEET_ROWS_MAX = 50_000`, `SEO_META_IMPORT_UNDO_DEPTH = 20`, `SEO_META_SHEET_COLUMNS`; `seoMetaSheetRowSchema` (entity type enum, uuid id, language 2–10 characters as `seoMetaScopeQuerySchema.locale`, ops `set`/`inherit` only), `seoMetaImportReportSchema` (`outcomes`, `importId: string | null` required, 0-based `index` / `firstIndexes`, warnings union with `key_differs { index }`), `seoMetaImportListResponseSchema`, `seoMetaImportRevertResponseSchema`, `SeoMetaOverrideCommandPort` fixture. *(2026-12-23, requirements from spec 220)*: add `SEO_META_SHEET_VALUE_COLUMNS` (rows of `contracts/seo-meta-sheet.md` §2a, positions 5–9, all `nullCell: 'not_emptyable'`, typed `readonly SeoFileColumn[]`), `SEO_META_SHEET_COLUMNS` derived from it (`readonly string[]`), `seoMetaSheetRowSchema` with `cells: record` keyed by the table's `field`, `SeoMetaExportRow.values: Record<string, string | null>`; every sheet row has a binding in `seo` (extends T110(e)).
- [X] T055 [US4] Implement in `CON/seo.ts`; add `SEO_META_IMPORT_NOT_REVERTIBLE` to `CON/errors.ts`. T054 green.
- [X] T056 [P] [US4] Failing `CMS/src/backend/…` read-port test: `listBySlugs(['about-us'])` returns every existing page with that slug (two pages in different parents ⇒ two records), none for an unknown slug, no deleted page; the `CmsPageReadPort` type fixture in `CON/cms.test.ts` includes the method.
- [X] T057 [US4] Implement `listBySlugs` on `CmsPageReadPort` in `CON/cms.ts` and in `cms`'s read-port implementation. T056 green.

**Read side**

- [ ] T058 [US4] Failing `SEO/src/backend/services/seo-meta-override-read.test.ts` additions for `exportSheetRows` (added to `SeoMetaOverrideReadPort` in `CON/seo.ts` now — an additive method — with its type fixture): one row per category/CMS override with `id`, `key` (category Global key, CMS **slug**), language, values; **inactive categories included**, deleted categories and deleted pages omitted; ordered by type, key, language; paged; `pl-PL` and `pl-pl` overrides of one page export as two rows. *(2026-12-23, requirements from spec 220)*: `values` keyed by projection key as stored; **every** override row of a covered page is a row, including one holding none of the five values (FR-064).
- [ ] T059 [US4] Implement `exportSheetRows` in `seo-meta-override-read.ts`. T058 green.
- [X] T118 [US4] *(2026-12-23, requirements from spec 220)* Failing `SEO/src/backend/commands/seo-meta-override.commands.test.ts` additions (FR-063, FR-065; `data-model.md` §8): `seoMetaOverrideHoldsNothing` is false for a state holding any non-null value key, **including a key it does not know** (`{ …address, robots: 'NOINDEX, FOLLOW' }`), true when every value key is `null`; `changedSeoMetaKeys` reads an absent key as `null` and never lists address keys; `applySeoMetaOverrideState(blank, seoMetaOverrideAuditState(row))` reproduces the row; **guard**: the value properties of `SeoMetaOverride` read from the ORM metadata (all but `id`, the address and the timestamps) each have a fixture, change the projection and survive the inverse — a property without a fixture fails, so the second of 216 and spec 220 to merge must extend the inverse.
- [X] T119 [US4] Implement `SeoMetaOverrideState`, `SEO_META_OVERRIDE_ADDRESS_KEYS`, `seoMetaOverrideHoldsNothing`, `changedSeoMetaKeys`, `applySeoMetaOverrideState` in `SEO/src/backend/commands/seo-meta-override.commands.ts`, beside `seoMetaOverrideAuditState`. T118 green.

**Import service and Commands**

- [X] T060 [US4] Failing `SEO/src/backend/services/seo-meta-import.service.test.ts` (unit, ports faked): matching by `id` **within `entity_type`** (wins; a differing `key` ⇒ `key_differs { index }`; a category id on a `cms_page` row ⇒ `not_found`); by key — category Global key compared after NFC + lower case (`Łódź` vs `łódź`, composed vs decomposed), CMS slug via one `listBySlugs` per batch; `not_found`, `ambiguous_key` (two CMS pages with one slug), `product_in_products_file`, `invalid_entity_type`, `invalid_language` (> 10 characters), `es-419` and `zh-Hant` accepted; language resolution exact → unique case-insensitive → `ambiguous_language`; `DUPLICATE_IN_FILE` on the resolved override (both rows); cell refusals `too_long`, `unsafe_url`, `not_emptyable` leave the row's other cells; outcomes `created` / `updated` / `removed` (all fields cleared) / `unchanged`; an inactive category accepted; `language_not_offered` and `seo_display_length` warnings; caps of 1 000 listed refusals with whole counts; > 50 000 rows ⇒ `400 VALIDATION_FAILED`. *(2026-12-23, requirements from spec 220)*: the cell checks run through `checkSeoCells` with the row's page and language, per batch of 1 000 rows, in the dry run and the apply alike; extended by T121.
- [X] T121 [US4] *(2026-12-23, requirements from spec 220)* Failing additions to `SEO/src/backend/services/seo-meta-import.service.test.ts` (FR-024 as amended, FR-061 – FR-064), using a **reduced sheet table without `ogImageUrl`** so a stored `ogImageUrl` stands for "a value the file has no column for" (research R-16): a stored row holding `title` + `ogImageUrl` and a file row `title = INHERIT` ⇒ `updated`, the row kept with its `ogImageUrl`; a stored row holding only `ogImageUrl` and a file row with every cell empty ⇒ `unchanged`; a changed row whose after-state holds nothing ⇒ `removed`; a stored row holding nothing and `INHERIT` cells ⇒ `unchanged`, not removed; a bad cell is a field error with its code and the row's other cells apply; the check receives the row's resolved page and language; with a test-only binding declaring `needs`, a 2 500-row file makes at most 3 lookups per page type (batches of 1 000), dry run and apply alike. Turned green by T061 (as amended) and T119.
- [X] T061 [US4] Implement `SEO/src/backend/services/seo-meta-import.service.ts` (categories through `catalogCategoryReadPort.listAll({ liveOnly: true })`, CMS through `findByIds` / `listBySlugs`, channels through `salesChannelResolutionPort`). T060 green. *(2026-12-23, requirements from spec 220)*: turns T060 **and T121** green; loads whole entity rows; decides with `data-model.md` §8's functions; columns from `SEO_META_SHEET_VALUE_COLUMNS`.
- [X] T062 [US4] Failing `BT/integration/seo/seo-meta-import-command.test.ts`: apply ⇒ one `seo_meta_override.import` audit entry `{ importId, created, updated, removed, unchanged, refused }`, one `seo_meta_imports` row and one `seo_meta_import_items` row per changed override (before/after, `ordinal`) in the same transaction; dry run ⇒ no row, no audit entry, no override change; nothing changed ⇒ no row, no entry, `importId: null` (FR-026); the 21st import deletes the oldest's items and sets its `revertible = false`. *(2026-12-23, requirements from spec 220)*: items' `before` / `after` are `seoMetaOverrideAuditState` of the row, whole (FR-065); extended by T122.
- [X] T122 [US4] [US5] *(2026-12-23, requirements from spec 220)* Failing additions to `BT/integration/seo/seo-meta-import-command.test.ts` and `BT/integration/seo/seo-meta-import-revert.test.ts` (FR-065, FR-066), with the reduced table of T121: items' `before` / `after` equal `seoMetaOverrideAuditState` of the row, whole; an import that sets `title` on a row holding `ogImageUrl` and is undone restores `title` and leaves `ogImageUrl`; an import that removed a row (all its table cells `INHERIT`, no other value) re-inserts it whole on undo; an `ogImageUrl` set after the import makes that override a conflict, never overwritten; an item whose state lacks a key the projection now has (hand-edited fixture) is no conflict when the row holds `null` there; both Commands call each composed announcer (spy) exactly once, after their writes, with one `SeoMetaRowChange` per changed override and `changedKeys` naming exactly what changed (`['title']`, not the untouched `ogImageUrl`); a rolled-back Command emits nothing; dry run and no-change import call no announcer. Turned green by T063, T065 and T067 (as amended).
- [X] T063 [US4] Add `SEO/src/backend/entities/seo-meta-import.entity.ts` and `seo-meta-import-item.entity.ts` (`@GlobalEntity()`, registered in `entities`), implement the migration from T052 (data-model.md §2 – §3) and `SEO/src/backend/commands/seo-meta-import.commands.ts` (`makeImportSeoMetaOverridesCommand`: bulk upsert/delete and item inserts in batches of 1 000 in the Command's transaction, retention); classify both entities for `check-entity-tenant-classification`. T062 green. *(2026-12-23, requirements from spec 220)*: writes through `applySeoMetaOverrideState`; turns T122's import half green.
- [X] T064 [US4] Failing additions to `BT/integration/seo/seo-meta-import-command.test.ts` (FR-047): after an applied import the (`entityType`, `entityId`) pairs it changed are announced through #2688's signal (as recorded by T051(d)), once per Command, in batches of ≤ 1 000, and not on a dry run or a no-change import; the revert announces the pairs it restored; no search job is produced. *(2026-12-23, requirements from spec 220)*: a sitemap clause was removed here (FR-047 as amended); assert also that the import and the revert hand their `SeoMetaRowChange` list once, after the writes, to each composed announcer (spy), that 216's announcer emits `SEO_META_CHANGED_EVENT` for the distinct pages in events of at most `SEO_META_CHANGED_MAX_TARGETS`, and that no search job is produced. (#2688's signal is `SEO_META_CHANGED_EVENT` on 216's base; T051(d) records it.)
- [X] T065 [US4] Implement the announcement in `seo-meta-import.commands.ts` (both Commands) with #2688's mechanism. T064 green. *(2026-12-23, requirements from spec 220)*: implement the announcer seam (`SeoMetaRowChangeAnnouncer[]` input of both Command factories, `contracts/ports.md` §7) and compose 216's pages announcer in `SEO/src/backend/index.ts`; T064 green.
- [X] T066 [US5] Failing `BT/integration/seo/seo-meta-import-revert.test.ts` (FR-031): undo restores created (deleted), updated (restored) and removed (re-inserted with its id) overrides; an override edited since is a conflict and untouched; **one created by the import and deleted since counts as reverted** (already in its prior state); **one removed by the import whose address was re-created since is a conflict** and the revert does not fail on the unique index; all conflicts ⇒ `undoStatus: 'none'`, still revertible, a later undo allowed; `reverted` / `partially_reverted` ⇒ a second undo `409 SEO_META_IMPORT_NOT_REVERTIBLE` with `details.importId`; an undo of a purged import ⇒ `409`; one `seo_meta_override.import.revert` audit entry with counts; items read in pages of 1 000 (a 2 500-item import). *(2026-12-23, requirements from spec 220)*: add (FR-065): restore writes the whole state; an item recorded without a key the current projection has compares and restores it as `null` (no spurious conflict); extended by T122.
- [X] T067 [US5] Implement `makeRevertSeoMetaImportCommand` in `seo-meta-import.commands.ts` over `applyUndo`, `readCurrent` by address and absence as `{ exists: false }` (data-model.md §4). T066 green. *(2026-12-23, requirements from spec 220)*: `readCurrent` compares with `changedSeoMetaKeys`, `restore` writes with `applySeoMetaOverrideState`; turns T122's revert half green.

**Ports and routes**

- [X] T068 [US4] Failing `SEO/src/backend/manifest.test.ts` / composition test: `seoMetaOverrideCommandPort` registered with `providePort`, its doc block opens with the item-2a promises; `SEO_META_IMPORT_NOT_REVERTIBLE` declared in `SEO/src/manifest.ts` `errorCodes` with sentences in `SEO/i18n/{en,pl}.json`.
- [X] T069 [US4] Implement in `SEO/src/backend/index.ts` and `SEO/src/manifest.ts`. T068 green.
- [X] T070 [US5] Failing `BT/contract/seo/seo-meta-imports.contract.test.ts`: `GET /api/v1/admin/seo/meta-imports` (`catalog:write`; 20 most recent, newest first) and `POST …/:id/revert` (`catalog:write`; 404, 409, Polish sentence); `403` without the code.
- [X] T071 [US5] Implement in `SEO/src/backend/routes.ts`. T070 green.

**Adapter and service mapping (`import_export`)**

- [ ] T072 [US4] Failing `IE/src/backend/services/adapters/seo-meta.adapter.test.ts`: header rules (unknown column, missing `entity_type`/`language`, duplicate ⇒ file error), > 50 000 rows ⇒ `400` **before** the port is called (spy), cell decoding with the products encoding (`NULL` ⇒ `not_emptyable` before the port, empty dropped, guard removed), `exportTable` writes `SEO_META_SHEET_COLUMNS` with the guard and a BOM; `name: 'seo_meta'`, `owners: ['seo']`, both permissions `catalog:write`, `refusedToNarrowedProductScopes: false`.
- [ ] T120 [US4] *(2026-12-23, requirements from spec 220)* Failing additions to `IE/src/backend/services/adapters/seo-meta.adapter.test.ts` (FR-060, FR-064): the header, the `NULL` refusal (from each row's `nullCell`), the guard and the export columns are derived from `SEO_META_SHEET_VALUE_COLUMNS` — with an injected test-only row the column is accepted, guarded and exported with no other change; the port receives `cells` keyed by `field`; an export row whose `values` hold only keys without a column is still written, its value cells empty. Turned green by T073.
- [ ] T073 [US4] Implement `IE/src/backend/services/adapters/seo-meta.adapter.ts`; add `seoMetaOverrideReadPort` and `seoMetaOverrideCommandPort` to `ImportExportPorts` (`IE/src/backend/services/adapter.ts`) and `IE/src/backend/index.ts` (`lazyPort`); register the adapter in `import-export-service.ts`; declare both edges `degrades-without` in `IE/src/manifest.ts` (`contracts/ports.md` §9); add the static `POST /api/v1/admin/import/seo_meta` route (10 MiB, `dryRun` query) in `IE/src/backend/routes.ts`. T072 green.
- [ ] T074 [US4] Failing additions to `CON/import-export.test.ts` — `importExportImportReportSchema` gains the sheet-only optional members `outcomes?`, `importId?: string | null`, warnings `language_not_offered`, `key_differs { rowNumber }` — and to `IE/src/backend/services/import-export-service.test.ts`: for `seo_meta`, `outcomes` and `importId` (including `null`) reach `ImportReport`; every 0-based position — errors, field errors, `key_differs.index`, `seo_display_length.firstIndexes` — becomes `rowNumber` / `firstRows` = index + 2; the response validates against the schema.
- [ ] T075 [US4] Implement the schema members in `CON/import-export.ts`, add `outcomes?` and `importId?` to `AdapterImportReport`, and the mapping in `import-export-service.ts` (it copies a fixed set of fields today). T074 green.
- [ ] T076 [US4] Contract test `BT/contract/import_export/seo-meta-sheet.contract.test.ts`: entity listed for a `catalog:write` holder only; export → edit → dry run → apply → export (US4 scenarios at fixture scale); an imported category override is the admin's **resolved** value (`GET /api/v1/admin/seo/meta/category/:id`, `sources.title = 'set'`); a CMS row keyed by slug; an inactive category accepted; round trip writes nothing; a **narrowed administrator** is answered `200` (FR-046). *(2026-12-23, requirements from spec 220)*: add T123's round-trip cases.
- [ ] T123 [US4] *(2026-12-23, requirements from spec 220)* Additions to `BT/contract/import_export/seo-meta-sheet.contract.test.ts` (FR-064): a stored override holding nothing (every value `NULL`, as the editor's `PUT` may leave it) is exported as a row and re-imported `unchanged`, with no import record and no announcement; the whole exported file re-imports with every row `unchanged`.
- [ ] T077 [P] [US6] Off-state test `BT/integration/import_export/seo-meta-off-state.test.ts`: `seo` off ⇒ entity absent from the list, `404` on export and import, `503 MODULE_DISABLED` on `meta-imports` routes; overrides, import records and items unchanged; back on ⇒ undo of an earlier import still works (SC-006).
- [ ] T078 [P] i18n: `IE/i18n/{en,pl}.json` — entity label *SEO metadata* / *Metadane SEO*, the sheet's row and cell codes (incl. `ambiguous_language`); `SEO/i18n/{en,pl}.json` — Recent imports strings used by PR-4b may land here or in PR-4b.
- [ ] T079 [P] Docs (English and Polish together): `IE/docs/import_export.md` § *Supported entities* + a new § *The SEO metadata sheet* (columns, identity by id or key/slug — the own slug, not a translation —, NFC, language rules, cells, report, export, limits, UTF-8; inactive categories are accepted, and their overrides cannot be seen or edited in the SEO editor until the category is activated — use the sheet's export, the sheet or undo meanwhile); `SEO/docs/seo.md` § *Bulk import and export* and § *Undoing an import* (depth 20, conflicts, what `none` means); the same in `PLD/modules/import_export.md` and `PLD/modules/seo.md` with their pins; no limitation sentence (the gate of T051 holds; T107 covers a waiver).
- [ ] T080 Generators + `pnpm install --lockfile-only`; PR-3 verification as T036, plus `check:port-shape`, `check:entry-presence`, `check-entity-tenant-classification`, and `pnpm --filter '!backend' run test` for `mod-cms`. *(2026-12-23, requirements from spec 220)*: also T118 – T123 (and T124 when it applies); `check:release-intent` shows `SEO_META_SHEET_VALUE_COLUMNS` and the sheet's record types as additions only.

## Phase 6a: Products admin UI — US1, US2, US3 (PR-4a, after PR-2, ungated)

- [X] T081 [P] Add `.changeset/2673-seo-metadata-products-admin.md` (`@endora-commerce/mod-import-export`: minor) — worded **products-only**.
- [X] T082 [US3] Failing `IE/src/admin/components/ImportProfileDialog.test.tsx`: the **Allow SEO metadata columns** checkbox with its help text, sent as `allowSeoColumns`; hidden while `seo` is not present and the stored value kept on save; the profiles list shows an "SEO" badge on opted-in profiles (`ImportProfilesSection.tsx`).
- [X] T083 [US3] Implement. T082 green.
- [X] T084 [US1] Failing `IE/src/admin/components/ProductsImport.test.tsx` additions: `seo_columns_ignored` and `seo_display_length` rendered with column names, counts and first rows; an unknown warning kind rendered generically.
- [X] T085 [US1] Implement in `ProductsImport.tsx`. T084 green. *(PR-4a: step B had already worded both warnings and the four refusal codes in `lib/import-report.ts`; the one gap, `seo_columns_ignored` while `seo` is off, is worded in `warningLabel` and `ImportWarningsList`, shared by every report.)*
- [X] T086 [US2] Failing `IE/src/admin/pages/ImportExportPage.test.tsx` additions: the products export offers *All columns* / *Catalog only* / *SEO only* (only *Catalog only* while `seo` is off) and sends `columns`; on `422 IMPORT_EXPORT_TOO_MANY_COLUMNS` the sentence offers the two partial exports as buttons. *(Coordinator ruling 2026-12-23, option A)*: the export without a choice is catalog-only (the API default, today's bytes); the choice is how an operator gets *All columns* or *SEO only* — and with them the byte order mark — without knowing `?columns=`.
- [X] T087 [US2] Implement in `ImportExportPage.tsx` (today's export link sends no `columns`). T086 green. *(Ruling 2026-12-23)*: *Catalog only* sends no `columns` (or `columns=catalog`), *All columns* `columns=all`, *SEO only* `columns=seo`. *(PR-4a: in `components/ProductsExport.tsx`, mounted by the page; *All columns* is labelled **Catalog and SEO** on screen, per the coordinator's brief.)*
- [X] T088 [P] Docs (English and Polish together): the products admin steps (profile checkbox, export choice, report warnings) in `IE/docs/import_export.md` and `PLD/modules/import_export.md`; `check:docs-translations`. Worded **products-only**.
- [ ] T089 [P] Ask `endora-commerce-designer` for a UX audit of the checkbox, the export choice and the report warnings against `.claude/skills/ux-laws/SKILL.md`; fold its findings in before merge.
- [ ] T090 PR-4a verification: `pnpm --filter admin run typecheck`, `lint`, the admin tests of `mod-import-export`, `pnpm run check:language`, the i18n ledger check (no hard-coded literal), `check:docs-translations`, `pnpm --filter admin run build`; the products-only wording check of T036 over the changeset and docs diff.

## Phase 6b: Sheet admin UI — US4, US5 (PR-4b, after PR-3, release-gated)

- [ ] T091 [P] Add `.changeset/2673-seo-metadata-sheet-admin.md` (`@endora-commerce/mod-import-export`, `@endora-commerce/mod-seo`: minor).
- [ ] T092 [US4] Failing `IE/src/admin/pages/ImportExportPage.test.tsx` additions: `seo_meta` import runs the dry run first, shows counts by outcome, refused rows and cells, warnings, then **Apply**; after apply a link to `/seo#recent-imports`.
- [ ] T093 [US4] Implement in `ImportExportPage.tsx`. T092 green.
- [ ] T094 [US5] Failing `SEO/src/admin/components/RecentImports.test.tsx`: admin-kit table (time, file, counts, status), **Undo import** with a confirmation stating the counts, conflicts listed after undo, `409` sentence, the button kept for an import whose undo restored nothing, empty / loading / error / read-only states, axe clean.
- [ ] T095 [US5] Implement `SEO/src/admin/components/RecentImports.tsx` and mount it on `SEO/src/admin/pages/SeoPage.tsx` with the `recent-imports` anchor. T094 green.
- [ ] T096 [P] Failing assertion in the existing palette keyword test of each module (FR-051): `open-seo` and `open-import-export-center` manifest `keywords` include the English words of `contracts/admin-api.md` §3; the `pl.json` bundles under their `keywordsKey` hold the Polish words, `en.json` the matching entries.
- [ ] T097 [P] Implement in `SEO/src/manifest.ts`, `IE/src/manifest.ts` and `SEO/i18n/{en,pl}.json`, `IE/i18n/{en,pl}.json`. T096 green; `registered-bundles-shape.test.ts` green.
- [ ] T098 [P] Docs (English and Polish together): the sheet admin steps (sheet import, Recent imports, undo) in `IE/docs/import_export.md`, `SEO/docs/seo.md` and their `PLD/modules/` copies; `check:docs-translations`.
- [ ] T099 [P] Ask `endora-commerce-designer` for a UX audit of the sheet import and Recent imports against `.claude/skills/ux-laws/SKILL.md`; fold its findings in before merge.
- [ ] T100 PR-4b verification: `pnpm --filter admin run typecheck`, `lint`, the admin tests of `mod-import-export` and `mod-seo`, `pnpm run check:language`, the i18n ledger check, `check:docs-translations`, `pnpm --filter admin run build`.

## Phase 7: Performance (PR-5)

- [ ] T101 [P] [US4] Bench `BT/perf/seo/seo-meta-sheet.bench.ts`: 50 000 rows (categories and CMS pages, two languages) — dry run and apply each ≤ 60 s (SC-003); undo of the same import ≤ 60 s; record the size of `seo_meta_import_items` after 20 such imports and the peak heap of the apply and the undo (data-model.md §3); record the numbers in the PR. Above the bound ⇒ stop and raise the BullMQ fallback of research R-10 with the architect before continuing. *(2026-12-23, requirements from spec 220)*: items are whole states (data-model §3 size note); record the per-state size.
- [ ] T102 [P] [US1] Bench `BT/perf/import_export/products-seo-import.bench.ts`: one file of 10 000 products × 2 languages × title + description within 10 MiB, dry run and apply ≤ 5 min each (SC-001); export of 50 000 products with `columns=seo` within the existing export's memory envelope.

## Phase 8: Documentation and upgrade note (PR-5)

- [ ] T103 [US1] Complete `IE/docs/import_export.md` and `PLD/modules/import_export.md` together: the Magento 2 mapping of `contracts/products-csv-seo.md` §7 and `contracts/seo-meta-sheet.md` §9 (a query per store view in the 215 style; categories by `id` or by the `store_id = 0` `url_key`, never a store-view `url_key`; NFC); advise exporting the products file before an SEO migration import (FR-033); slicing a file over 10 MiB.
- [ ] T104 Upgrade note: add a section to the upgrade page of the release then open under `docs/docs/upgrading-an-instance/` and its Polish copy under `PLD/upgrading-an-instance/`: **Operators** — products files can carry SEO; existing import profiles do **not** write SEO until *Allow SEO metadata columns* is ticked; the products export now carries SEO columns wherever a product holds its own value (spreadsheets that expect a fixed column set may need adjusting; `columns=catalog` gives the old file) and starts with a BOM; an import that is not UTF-8 is now refused; the new SEO metadata sheet and undo. **Only if #2687 / #2688 ship in this same release** (check the release's changesets): category and CMS page overrides — imported or entered in the admin — now take effect; if they shipped in an earlier release, omit the sentence. **API clients** — `allowSeoColumns` on profiles, the centre report schema and its warning kinds, `?columns=`, `IMPORT_EXPORT_TOO_MANY_COLUMNS`, `POST /api/v1/admin/import/seo_meta`, `meta-imports` routes, `SEO_META_IMPORT_NOT_REVERTIBLE`; the product editor accepts a site-relative `ogImageUrl`. **Module authors** — `seoMetaOverrideReadPort`, `seoMetaOverrideCommandPort`, `CmsPageReadPort.listBySlugs`, `importProducts({ writeSeo })`, `exportScopedValues({ columns })`, `ScopedValuesExport.globalColumns`; `search` skips SEO-only `product.updated.v1`. No manual step: the migrations run with the release.
- [ ] T105 [P] Add `.changeset/2673-seo-metadata-docs.md` (`@endora-commerce/mod-import-export`, `@endora-commerce/mod-seo`: patch).
- [ ] T106 PR-5 verification: `pnpm --filter docs run build`; `pnpm --filter backend run check:module-docs`; `check:docs-translations`; `pnpm run check:naming && pnpm run check:language`; `pnpm --filter backend exec vitest run --config vitest.unit.config.ts test/unit/docs`.

## Conditional

- [ ] T107 **Only if the owner waives the gate of T051 for a slip of #2687 or #2688**: write the FR-053
- [ ] T124 *(2026-12-23, requirements from spec 220)* **Only if spec 220's PR-1 (migration `seo_page_directives`) is an ancestor of PR-3's base**: add the real-column cases to T121 – T123 and T046 — a category override with a title and a *noindex* directive, `title = INHERIT` ⇒ `updated` and the directive kept; an override holding only a robots directive or only a canonical override exported and re-imported `unchanged`; undo restores a directive the import removed with its row and reports one set after the import as a conflict; `changedKeys` names `robots`; a product Global row holding only `robots` round-trips through the products file. Otherwise record in the PR body that spec 220's T070 carries these cases.
  limitation (category and CMS page overrides, imported or entered in the admin, are stored but not
  yet applied, naming the open issue) into `SEO/docs/seo.md`, `IE/docs/import_export.md`, their
  Polish copies under `PLD/modules/` (in the PR that would otherwise ship without it — PR-3), and the
  upgrade note of T104; remove it again in the PR that ships the slipped fix. Skip this task
  otherwise.

## Dependencies & execution order

- PR-1 first; PR-2 depends on PR-1; neither is gated (ruling OQ-1 as amended), but both are
  products-only in wording. PR-3 depends on PR-1 and on the fixes of #2687 and #2688, and runs the
  full gate check first (T051; draft until it passes). PR-2 and PR-3
  touch `CON/seo.ts`, `SEO/src/backend/index.ts` and `seo-meta-override-read.ts` in common — merge
  PR-2 first, or rebase PR-3 on it. PR-4a (products admin UI) needs PR-2 only and is ungated. PR-4b (sheet admin UI) needs PR-3 and PR-4a, so it inherits the gate. PR-5
  last.
- Within a phase: contracts → failing test → implementation → generators → verification.
- MVP: PR-1 + PR-2 + PR-4a (US1, US2, US3, and US6 for products, with their admin UI).
- *(2026-12-23, requirements from spec 220)* PR-1 step A (T108 – T114, T020 – T023) comes first and
  is pushed alone; step B (the rest of PR-1, with T115 – T116) builds on it. Within step A: T108 → T109
  → (T110 → T111 ‖ T112 after T109) → T113 → T020 – T023 → T114. In PR-3, T118 → T119 come before
  T061; T121 and T122 are failing before T061 / T063 / T065 / T067. Spec 220's PR-6 needs step A for
  its products columns and PR-3 for its sheet columns.

## Parallel examples

- PR-1 step A: after T109, T110 ‖ T112 (separate packages). PR-1: T003, T005, T007, T009, T011 in parallel; T018 beside T020 and T024; T032 – T035 in parallel after T031.
- PR-3: T054 ‖ T056; then T058 ‖ T060; T077, T078, T079 in parallel after T076.
- PR-4a: T082 – T087 are separate components; PR-4b: T092 – T097 likewise.

## Requirement coverage

| FR | Tasks |
| --- | --- |
| FR-001, FR-002 | T018, T019, T032 |
| FR-003 | T007, T008, T020, T022 |
| FR-004 | T027, T060 |
| FR-005, FR-006, FR-007 | T020 – T023, T026 |
| FR-010 – FR-012 | T013 – T016, T082 |
| FR-011 | T026 |
| FR-013 | T020, T033 |
| FR-015 – FR-017 | T042 – T046 |
| FR-018 | T044 – T046, T086 |
| FR-020 – FR-026 | T054 – T063, T072 – T076 |
| FR-027 | T011, T012, T072 |
| FR-028 | T072, T076 |
| FR-030 – FR-032 | T062, T066, T067, T070, T094 |
| FR-033 | T103 |
| FR-040 – FR-042 | T028, T047, T077, T082 |
| FR-045 | T011, T012, T044 |
| FR-046 | T032, T048, T076 |
| FR-047 | T024, T025, T064, T065 |
| FR-050 | T034, T068, T078, T097, T035, T049, T079, T088 |
| FR-051 | T096, T097 |
| FR-052 | T035, T049, T079, T088, T103, T104 |
| FR-053 (release gate) | T051, T107 (conditional) |
| SC-001, SC-003 | T101, T102 |
| SC-002 | T046, T076 |
| SC-004 | T026, T033 |
| SC-005 | T066 |
| SC-006 | T047, T077 |
| FR-060 (column tables) *(2026-12-23)* | T108, T109, T018, T019, T115, T116, T117, T043, T054, T120 |
| FR-061 (per-cell check, reason named) | T110, T111, T112, T113, T020, T022, T060, T121 |
| FR-062 (batched stored-data lookups) | T110, T112, T115, T121 |
| FR-063 (whole-row removal) | T118, T119, T121, T124 |
| FR-064 (round trip incl. rows outside the file's columns) | T040, T046, T058, T117, T120, T121, T123, T124 |
| FR-065 (audit and undo of the whole row) | T062, T066, T118, T122, T124 |
| FR-066 (which rows changed; directive announcements) | T064, T065, T122; products: T020, T023, T024, T025 (OQ-7 ruled B) |
| FR-067 (opt-in covers every SEO column) | T026, T115 |
| FR-003 (as amended: codes name the reason) | T020, T022, T110, T112 |
| FR-047 (as amended: no "no sitemap effect") | T064 |

## Ruling traceability

Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override.

| Ruling | Tasks it shaped |
| --- | --- |
| OQ-1 (as amended) — bugs #2687, #2688 fixed first; the category/CMS sheet release-gated, the products file not | T002, T037, T036, T050 (products-only wording), T051 (full gate, front of PR-3; PR-4b follows), T090 (PR-4a products-only wording), T076, T079, T107, T104 |
| OQ-2 — ignore SEO columns with one warning naming them and the profile setting | T026, T028, T029, T034, T084 |
| OQ-3 — no robots/canonical (feature issue #2689) | T018 (the refused headers) |
| OQ-4 — widen the product `ogImageUrl` to `ogImageUrlSchema` | T007, T008, T104 |
| OQ-5 — whole-import undo for the sheet (last 20), none for products | T062, T066, T067, T103 |
| OQ-6 — `catalog:write` for the sheet, no new permission code | T072, T076 |
| OQ-7 — products directive announcements *(ruled B, 2026-12-23)* | T020 – T025, in PR-1 step A: `seo:<field>` beside `seo` in `changedFields` (import and save), the search skip reading `seo` / `seo:*` |
