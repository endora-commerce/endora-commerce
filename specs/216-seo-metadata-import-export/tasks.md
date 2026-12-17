---
description: "Task list for feature 216 — bulk import and export of SEO metadata"
---

# Tasks: Bulk import and export of SEO metadata

**Input**: `specs/216-seo-metadata-import-export/` — `spec.md`, `plan.md`, `research.md` (R-1 – R-13),
`data-model.md`, `contracts/` (`products-csv-seo.md`, `seo-meta-sheet.md`, `ports.md`,
`admin-api.md`), `quickstart.md`.
**Measured against**: `origin/master` `f3825832ea`.

**Tests**: required — Constitution III (TDD, NN). In every phase a test task comes **before** the
implementation task it proves and must be seen **failing** first. Each PR ends with its own
verification task.

**Rulings**: Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override
(spec.md § *Rulings*, OQ-1 – OQ-6). Nothing blocks on them; § *Ruling traceability* at the end lists
the tasks each ruling shaped.

**Release gate** (ruling OQ-1, plan.md § *Release gate*): bugs #2687 (the resolver ignores
language-scoped category/CMS rows) and #2688 (the storefront does not render category/CMS SEO
overrides) are fixed in their own standalone PRs **before** 216 ships. PR-5 merges only after both
fixes are on `master` (T073); every 216 changeset body says *"Not to be released before #2687 and
#2688."*

**Branching**: each PR below branches from `origin/master` (after the PR it depends on has merged)
and targets `master`. No integration branch: each PR is shippable on its own and off-safe.

## Format: `[ID] [P?] [Story] Description`

- **[P]**: parallelisable (different files, no dependency on an unfinished task)
- **[USn]**: user story of spec.md (US1 product SEO in, US2 product SEO out / round trip, US3 opt-in
  safety, US4 category/CMS sheet, US5 undo, US6 off-state)
- Paths: `CON/` = `packages/contracts/src/`, `SEO/` = `packages/modules/seo/`,
  `IE/` = `packages/modules/import_export/`, `CAT/` = `packages/modules/catalog/`,
  `BT/` = `backend/test/`, `PLD/` = `docs/i18n/pl/docusaurus-plugin-content-docs/current/`

## Shipping: phases → pull requests

| PR | Phases | Ships | Depends on |
| --- | --- | --- | --- |
| **PR-1** product SEO import + opt-in | 1, 2, 3 | contracts, profile flag (migration, Commands, API), products grammar, `catalog` import path, adapter opt-in / ignore / off refusal, warnings, OQ-4 widening | — |
| **PR-2** product SEO export + round trip | 4 | `seoMetaOverrideReadPort.listProductOverrides`, `catalog` export, adapter columns, round-trip tests | PR-1 |
| **PR-3** SEO sheet backend | 5 | `seo` ports, import service, import + revert Commands, `seo_meta_imports`, routes, `seo-meta` adapter and route | PR-1 |
| **PR-4** admin surfaces | 6 | profile checkbox, products report warnings, sheet import UI, Recent imports + undo, palette keywords, designer review | PR-1, PR-3 |
| **PR-5** docs, upgrade note, benches | 7, 8 | `import_export` and `seo` pages EN + PL, Magento 2 mapping, upgrade-note paragraph, perf benches, release-gate check | PR-1 – PR-4 + fixes of #2687 and #2688 on `master` |

Every PR: its own changeset under `.changeset/` (`minor` for an added capability in 0.x, `patch`
for a fix), its own English docs fragment for what it ships, its own off-state tests for the surface
it adds, and — when it adds a migration, entity, port, error code or manifest edge —
`pnpm --filter backend run composer:generate`, `pnpm --filter backend run manifests:generate` and
`pnpm install --lockfile-only`, with the generated files committed in the same PR.

---

## Phase 1: Setup (PR-1)

- [ ] T001 Scaffold the profile migration: `pnpm --filter backend run migration:new -- --module import_export --name import_profile_allow_seo_columns` (lands in `IE/src/migrations/`; do not pick a number or rename the class).
- [ ] T002 [P] Add `.changeset/2673-seo-metadata-products-import.md` (`@endora-commerce/contracts`, `@endora-commerce/mod-import-export`, `@endora-commerce/mod-catalog`: minor) — products file `seo:*` columns, profile *Allow SEO metadata columns* (existing profiles off), `writeSeo` option, the widened product `ogImageUrl` rule, the new warning kinds; body ends *"Not to be released before #2687 and #2688."*

## Phase 2: Foundational — contracts and the profile flag (PR-1)

- [ ] T003 [P] Failing `CON/seo.test.ts` additions: `SEO_TITLE_DISPLAY_LENGTH = 60`, `SEO_DESCRIPTION_DISPLAY_LENGTH = 160`, `SEO_META_SHEET_ROWS_MAX`, `SEO_META_IMPORT_UNDO_DEPTH`; and `CON/import-export.test.ts`: `importProfileSchema.allowSeoColumns` required boolean, `createImportProfileRequestSchema` defaults it to `false`, the update schema accepts it alone; the `BulkImportReport.warnings` union accepts `seo_columns_ignored` and `seo_display_length` (`firstRows` ≤ 20).
- [ ] T004 Implement the constants in `CON/seo.ts`, the profile schema members in `CON/import-export.ts`, the warning members; make `SEO/src/backend/services/meta-tag-resolver.service.ts` import the two display lengths instead of its local `TITLE_MAX` / `DESCRIPTION_MAX`. T003 green.
- [ ] T005 [P] Failing `CON/product-scoped-values.test.ts` case: `scopedValueChangesSchema.seo.ogImageUrl` accepts `/media/x.jpg`, refuses `//evil.example/x`, `/\evil`, `javascript:…` and `https://user:pw@host/x`; then switch it from `httpUrlSchema` to `ogImageUrlSchema` in `CON/product-scoped-values.ts` (keep `httpUrlSchema` exported for its other users). Green.
- [ ] T006 [P] Failing `CON/catalog.test.ts` type test (or a `satisfies` fixture): `CatalogBulkImportPort.importProducts` accepts `{ dryRun, writeSeo }`; `ScopedValuesExport.globalColumns` optional. Implement in `CON/catalog.ts` with the doc-block sentence of `contracts/ports.md` §4.
- [ ] T007 [US3] Failing `BT/integration/import_export/import-profile-allow-seo-migration.test.ts`: after the migration every existing profile reads `allow_seo_columns = false`; `down()` drops the column.
- [ ] T008 [US3] Implement the migration from T001 (`alter table import_profiles add column allow_seo_columns boolean not null default false`); add `allowSeoColumns` to `IE/src/backend/entities/import-profile.entity.ts` (`OptionalProps`). T007 green.
- [ ] T009 [US3] Failing additions to `IE/src/backend/routes.test.ts` and `BT/contract/import_export/import-profiles.contract.test.ts`: create/patch accept `allowSeoColumns`, GET answers it, default `false`; `import_profile.update` toggling it writes one audit entry whose before/after carry `allowSeoColumns` and nothing else changed (FR-012).
- [ ] T010 [US3] Implement in `IE/src/backend/commands/import-profile.commands.ts` (`auditStateOf`, create/update inputs) and `IE/src/backend/services/import-profile.service.ts`. T009 green.
- [ ] T011 Run `composer:generate`, `manifests:generate`, `pnpm install --lockfile-only`; commit the migrations registry.

## Phase 3: Product SEO import — US1, US3, US6 (PR-1)

**Grammar (`import_export`)**

- [ ] T012 [P] [US1] Failing `IE/src/backend/services/adapters/products-csv-grammar.test.ts` (new, co-located): `seo:title`, `seo:title@pl_retail`, `seo:title@pl_retail/pl-PL`, `seo:ogImageUrl[pl_PL]`, `seo:description[pl_PL|magento_de]` parse as scoped/locale text columns (`guarded: true`); `seo:robots`, `seo:canonical`, `robots`, `canonical` are file errors; `seo:title@unknown` and a language the channel lacks are file errors; `seo:title@PL_RETAIL/pl-pl` and `seo:title@pl_retail/pl-PL` are a duplicate.
- [ ] T013 [US1] Extend `FIELD` in `IE/src/backend/services/adapters/products-csv-grammar.ts` with `seo:(title|description|ogTitle|ogDescription|ogImageUrl)`; `isGuardedField` in `products.adapter.ts` treats `seo:*` as text. T012 green.

**Writer (`catalog`)**

- [ ] T014 [US1] Failing `CAT/src/backend/services/scoped-values-import.test.ts` additions (pure planning): path `import` + `writeSeo` accepts `seo:<field>` cells at G, C, CL; without `writeSeo` (and on path `connector` always) each is `not_supported` (FR-013); over-long values, `INHERIT` at Global and an unsafe image URL are refused per cell with the save's codes (`invalid`, `inherit_at_global`); a channel the product is not in is `SCOPE_INVALID`; a cell equal to the stored own value plans nothing (FR-006).
- [ ] T015 [US1] Implement in `CAT/src/backend/services/scoped-values-import.ts`: `cellChanges` maps `seo:<field>` → `{ seo: { <field>: value } }` when allowed; SEO changes collected per scope beside the plans (`PlannedIntegration.seo`); `planImport` / `planIntegrationCells` take `writeSeo`. T014 green.
- [ ] T016 [US1] Failing `BT/integration/catalog/products-import-seo.test.ts`: one row with SEO and `name` cells at three scopes ⇒ one `product.scoped_values.import` audit entry with `seo:title@G`, `seo:title@CL:<id>/pl-PL` before/after and `changedFields` ⊇ `['name','seo']`; one `product.updated.v1` naming `seo`; `NULL` stores `''`, `INHERIT` removes; an unsafe image URL refuses that cell and the `name` cell applies; an SEO-only row equal to stored ⇒ no audit entry, no event, no version bump; dry run validates the same and writes nothing; `seo` switched off between parse and Command ⇒ SEO cells `not_supported`, the rest applies.
- [ ] T017 [US1] Implement in `runScopedImport` / `planScopedImport` (`CAT/src/backend/services/scoped-values-import.ts`) and `importProducts` (`CAT/src/backend/services/catalog-bulk-import.service.ts`): presence probe, `seoProductMetaWritePort.readWithin`, drop unchanged, `applyWithin` on the Command's `em`, the save's `addSeoAudit` keys (extract it from `CAT/src/backend/commands/scoped-values.commands.ts` into a shared helper rather than copying), `seo` in `changedFields`; wire the write port into `ScopedImportDeps` in `CAT/src/backend/index.ts`; extend the `seoProductMetaWritePort` `refuses-without` sentence in `CAT/src/manifest.ts` (`contracts/ports.md` §7). T016 green.

**Adapter (`import_export`)**

- [ ] T018 [US3] Failing `IE/src/backend/services/adapters/products.adapter.test.ts` additions: profile without `allowSeoColumns` ⇒ SEO cells never reach the port (spy), the report carries one `seo_columns_ignored` with the column names, the non-empty cell count and `profileSetting: 'allowSeoColumns'`, the other columns apply; with it ⇒ cells reach `importProducts` with `writeSeo: true`; `cellCounts` include SEO columns (FR-007).
- [ ] T019 [US1] Failing additions to the same file: `seo_display_length` per column for titles > 60 and descriptions > 160 (`firstRows` ≤ 20, spreadsheet numbering), not for ignored columns, never a refusal (FR-004).
- [ ] T020 [US6] Failing additions to the same file: `seo` not present ⇒ a header naming any SEO column throws `ProductsFileError` naming each column with "SEO is switched off"; a header without SEO columns imports as before (FR-040).
- [ ] T021 [US1] Implement T018–T020 in `IE/src/backend/services/adapters/products.adapter.ts` (presence via `effectiveState.isPresent('seo')` before parsing; drop columns for the ignore case; pass `writeSeo`). PR-1 resolves no `seo` port from `import_export`, so the presence check is a module-id probe and no manifest edge is added yet (the two edges arrive with their ports in T051). Green.
- [ ] T022 [P] [US1] Contract test `BT/contract/import_export/products-import-seo.contract.test.ts`: `POST /api/v1/admin/import/products?profileId=&dryRun=` end to end for the three profile/presence rows of `contracts/products-csv-seo.md` §3, Polish `Accept-Language` sentence of the file error.
- [ ] T023 [P] [US3] Regression test: `catalogProductCommandPort.applyScopedValues` with `seo:title` cells still answers `not_supported` per cell (`BT/contract/catalog/product-command-port-seo-refused.test.ts`).
- [ ] T024 [P] i18n: `IE/i18n/{en,pl}.json` — warning sentences (`seo_columns_ignored` naming the profile setting, `seo_display_length`), the off-state file error; `pnpm run check:language`.
- [ ] T025 [P] Docs fragment (English): `IE/docs/import_export.md` § *The products import* — SEO columns, the profile choice, warnings, off state.
- [ ] T026 PR-1 verification: `pnpm run build:packages`; `pnpm -r run typecheck`; `pnpm -r run lint`; `pnpm --filter backend run test:unit:fast`; targeted `vitest run` of every test above plus the existing `products.adapter.test.ts`, `scoped-values-import*.test.ts`, `scoped-values.commands*.test.ts`; `pnpm --filter '!backend' run test` for `contracts`, `mod-import-export`, `mod-catalog`, `mod-seo`; `pnpm run check:naming && pnpm run check:language`; `check:module-boundary`, `check:port-dependencies`; generators produce no diff; grep `BT/**` for any path this PR moved.

## Phase 4: Product SEO export and round trip — US2 (PR-2)

- [ ] T027 [P] Add `.changeset/2673-seo-metadata-products-export.md` (`@endora-commerce/contracts`, `@endora-commerce/mod-seo`, `@endora-commerce/mod-catalog`, `@endora-commerce/mod-import-export`: minor).
- [ ] T028 [P] [US2] Failing `CON/seo.test.ts` type fixture for `SeoMetaOverrideReadPort` (both methods, `Container name:` marker) and `SeoProductOverrideRow`; implement the interface in `CON/seo.ts` (`contracts/ports.md` §1).
- [ ] T029 [US2] Failing `SEO/src/backend/services/seo-meta-override-read.test.ts`: `listProductOverrides` pages by cursor in (productId, channelId, languageCode) order, own values as `{ own }` / `{ own: { empty: true } }`, never category rows; registered with `providePort` and gated (owner off ⇒ `ModuleDisabledError`).
- [ ] T030 [US2] Implement `SEO/src/backend/services/seo-meta-override-read.ts` (`listProductOverrides` now; `exportSheetRows` stubbed to throw until T041) and `ctx.di.providePort('seoMetaOverrideReadPort', …)` in `SEO/src/backend/index.ts`. T029 green.
- [ ] T031 [US2] Failing `CAT/src/backend/services/catalog-bulk-import.service.test.ts` (or `BT/integration/catalog/products-export-seo.test.ts`): `exportScopedValues` with `seo` present returns `globalColumns` for Global SEO values and scoped SEO columns in rank order; orphans (channel left, language dropped) excluded (FR-016); with `seo` absent no SEO column and the read port is not resolved.
- [ ] T032 [US2] Implement in `CAT/src/backend/services/catalog-bulk-import.service.ts` (presence probe, `lazyPort` read in pages, the existing orphan filter, `RANK` extended with the five SEO fields after the catalog fields); declare `seoMetaOverrideReadPort` `degrades-without` in `CAT/src/manifest.ts`. T031 green.
- [ ] T033 [US2] Failing `IE/src/backend/services/adapters/products.adapter.test.ts` additions: `exportTable` writes Global SEO columns after the fixed header, then scoped ones; `NULL` for `''`, `INHERIT` where none; formula guard on a value starting with `=` / `-` (US2 scenario 3). Implement in `products.adapter.ts`. Green.
- [ ] T034 [US2] Round-trip test `BT/integration/import_export/products-seo-round-trip.test.ts` (SC-002 shape at a fixture scale): export → import unchanged through an opted-in profile and through a non-opted profile ⇒ `imported: 0`, no audit entry, no `product.updated.v1`.
- [ ] T035 [P] [US6] Off-state test `BT/integration/import_export/products-seo-off-state.test.ts`: `seo` off ⇒ export without SEO columns, import with SEO header `400`, without `200`; back on ⇒ export unchanged from before (SC-006).
- [ ] T036 [P] Docs fragment (English): `IE/docs/import_export.md` § *Export* — SEO columns.
- [ ] T037 Generators + `pnpm install --lockfile-only`; PR-2 verification as T026.

## Phase 5: SEO sheet backend — US4, US5, US6 (PR-3)

- [ ] T038 Scaffold: `pnpm --filter backend run migration:new -- --module seo --name seo_meta_imports`.
- [ ] T039 [P] Add `.changeset/2673-seo-metadata-sheet.md` (`@endora-commerce/contracts`, `@endora-commerce/mod-seo`, `@endora-commerce/mod-import-export`: minor).

**Contracts**

- [ ] T040 [P] [US4] Failing `CON/seo.test.ts` additions: `seoMetaSheetRowSchema` (entity type enum, uuid id, language grammar, ops `set`/`inherit` only), `seoMetaImportReportSchema` (outcomes, counts, warnings union, `importId` nullable), `seoMetaImportListResponseSchema`, `seoMetaImportRevertResponseSchema`, `SeoMetaOverrideCommandPort` fixture; implement in `CON/seo.ts`; add `SEO_META_IMPORT_NOT_REVERTIBLE` to `CON/errors.ts`.

**Read side**

- [ ] T041 [US4] Failing `SEO/src/backend/services/seo-meta-override-read.test.ts` additions for `exportSheetRows`: one row per category/CMS override with `id`, `key` (category `slug`, CMS path), language, values; inactive/deleted categories and deleted pages omitted; ordered by type, key, language; paged. Implement in `seo-meta-override-read.ts`. Green.

**Import service and Commands**

- [ ] T042 [US4] Failing `SEO/src/backend/services/seo-meta-import.service.test.ts` (unit, ports faked): matching by `id` (wins; differing `key` ⇒ `key_differs`), by key (category Global key via one `listAll`, CMS path via `findByPath` per distinct key); `not_found`, `ambiguous_key`, `product_in_products_file`, `invalid_entity_type`, `invalid_language`, `DUPLICATE_IN_FILE` (both rows); cell refusals `too_long`, `unsafe_url`, `not_emptyable` leave the row's other cells; outcomes `created` / `updated` / `removed` (all fields cleared) / `unchanged`; language spelling rule (existing row, then a channel's, then the file's); `language_not_offered` and `seo_display_length` warnings; caps of 1 000 listed refusals with whole counts; > 50 000 rows ⇒ `422`.
- [ ] T043 [US4] Implement `SEO/src/backend/services/seo-meta-import.service.ts` (resolves through the `lazyPort` category, CMS and sales-channel reads `seo` already declares). T042 green.
- [ ] T044 [US4] Failing `BT/integration/seo/seo-meta-import-command.test.ts`: apply ⇒ one `seo_meta_override.import` audit entry `{ importId, created, updated, removed, unchanged, refused }`, one `seo_meta_imports` row with `RevertRecord[]` per touched override; dry run ⇒ no row, no audit entry, no override change; nothing changed ⇒ no row, no entry, `importId: null` (FR-026, US4 scenario 8); the 21st import clears the oldest's `revert_state` and sets `revertible = false`.
- [ ] T045 [US4] Add `SEO/src/backend/entities/seo-meta-import.entity.ts` (`@GlobalEntity()`, registered in `entities`), implement the migration from T038 (data-model.md §2) and `SEO/src/backend/commands/seo-meta-import.commands.ts` (`makeImportSeoMetaOverridesCommand`, bulk upsert/delete in the Command's transaction, revert state, retention); classify the entity for `check-entity-tenant-classification`. T044 green.
- [ ] T046 [US5] Failing `BT/integration/seo/seo-meta-import-revert.test.ts`: undo restores created (removed), updated (restored) and removed (recreated with its id) overrides; an override edited since, and one created by the import and deleted since, are conflicts and untouched; `undoStatus` `reverted` / `partially_reverted`; one `seo_meta_override.import.revert` audit entry with counts; a second undo and an undo of a purged import ⇒ `409 SEO_META_IMPORT_NOT_REVERTIBLE` with `details.importId`.
- [ ] T047 [US5] Implement `makeRevertSeoMetaImportCommand` in `seo-meta-import.commands.ts` over `applyUndo` with `RevertHandlers` modelling absence as `{ exists: false }` (data-model.md §2). T046 green.

**Ports and routes**

- [ ] T048 [US4] Failing `SEO/src/backend/manifest.test.ts` / composition test: `seoMetaOverrideCommandPort` registered with `providePort`, its doc block opens with the item-2a promises; `SEO_META_IMPORT_NOT_REVERTIBLE` declared in `SEO/src/manifest.ts` `errorCodes` with sentences in `SEO/i18n/{en,pl}.json`. Implement in `SEO/src/backend/index.ts` and `SEO/src/manifest.ts`. Green.
- [ ] T049 [US5] Failing `BT/contract/seo/seo-meta-imports.contract.test.ts`: `GET /api/v1/admin/seo/meta-imports` (`catalog:write`; 20 most recent, newest first) and `POST …/:id/revert` (`catalog:write`; 404, 409, Polish sentence); `403` without the code. Implement in `SEO/src/backend/routes.ts`. Green.

**Adapter (`import_export`)**

- [ ] T050 [US4] Failing `IE/src/backend/services/adapters/seo-meta.adapter.test.ts`: header rules (unknown column, missing `entity_type`/`language`, duplicate ⇒ file error), cell decoding with the products encoding (`NULL` ⇒ `not_emptyable` before the port, empty dropped, guard removed), the report mapped to the centre's shape (row numbers +2), `exportTable` writes `SEO_META_SHEET_COLUMNS` with the guard; `owners: ['seo']`, both permissions `catalog:write`.
- [ ] T051 [US4] Implement `IE/src/backend/services/adapters/seo-meta.adapter.ts`; add `seoMetaOverrideReadPort` and `seoMetaOverrideCommandPort` to `ImportExportPorts` (`IE/src/backend/services/adapter.ts`) and `IE/src/backend/index.ts` (`lazyPort`); register the adapter in `IE/src/backend/services/import-export-service.ts`; declare both edges `degrades-without` in `IE/src/manifest.ts`; add the static `POST /api/v1/admin/import/seo-meta` route (10 MiB, `dryRun` query) in `IE/src/backend/routes.ts`. T050 green.
- [ ] T052 [US4] Contract test `BT/contract/import_export/seo-meta-sheet.contract.test.ts`: entity listed for a `catalog:write` holder only; export → edit → dry run → apply → export (US4 scenarios 1–8 at fixture scale); round trip writes nothing.
- [ ] T053 [P] [US6] Off-state test `BT/integration/import_export/seo-meta-off-state.test.ts`: `seo` off ⇒ entity absent from the list, `404` on export and import, `503 MODULE_DISABLED` on `meta-imports` routes; rows, import records and revert state unchanged; back on ⇒ undo of an earlier import still works (SC-006).
- [ ] T054 [P] i18n: `IE/i18n/{en,pl}.json` — entity label *SEO metadata* / *Metadane SEO*, the sheet's row and cell codes; `SEO/i18n/{en,pl}.json` — Recent imports strings used by PR-4 may land here or in PR-4.
- [ ] T055 [P] Docs fragment (English): `IE/docs/import_export.md` § *Supported entities* + a new § *The SEO metadata sheet*; `SEO/docs/seo.md` § *Bulk import and export* and § *Undoing an import*, with no limitation sentence (the fixes of #2687 and #2688 ship first; T074 covers a slip).
- [ ] T056 Generators + `pnpm install --lockfile-only`; PR-3 verification as T026, plus `check:port-shape`, `check:entry-presence`, `check-entity-tenant-classification`.

## Phase 6: Admin surfaces — US1, US3, US4, US5 (PR-4)

- [ ] T057 [P] Add `.changeset/2673-seo-metadata-admin.md` (`@endora-commerce/mod-import-export`, `@endora-commerce/mod-seo`: minor).
- [ ] T058 [US3] Failing `IE/src/admin/components/ImportProfileDialog.test.tsx`: the **Allow SEO metadata columns** checkbox with its help text, sent as `allowSeoColumns`; hidden while `seo` is not present and the stored value kept on save; the profiles list shows an "SEO" badge on opted-in profiles (`ImportProfilesSection.tsx`). Implement. Green.
- [ ] T059 [US1] Failing `IE/src/admin/components/ProductsImport.test.tsx` additions: `seo_columns_ignored` and `seo_display_length` rendered with column names, counts and first rows; an unknown warning kind rendered generically. Implement in `ProductsImport.tsx`. Green.
- [ ] T060 [US4] Failing `IE/src/admin/pages/ImportExportPage.test.tsx` additions: `seo-meta` import runs the dry run first, shows counts by outcome, refused rows and cells, warnings, then **Apply**; after apply a link to `/seo#recent-imports`. Implement. Green.
- [ ] T061 [US5] Failing `SEO/src/admin/components/RecentImports.test.tsx`: admin-kit table (time, file, counts, status), **Undo import** with a confirmation stating the counts, conflicts listed after undo, `409` sentence, empty / loading / error / read-only states, axe clean. Implement `SEO/src/admin/components/RecentImports.tsx` and mount it on `SEO/src/admin/pages/SeoPage.tsx` with the `recent-imports` anchor. Green.
- [ ] T062 [P] Palette keywords (FR-051): `keywordsKey` bundles of `open-seo` (`SEO/i18n/{en,pl}.json`) and `open-import-export-center` (`IE/i18n/{en,pl}.json`) gain the words of `contracts/admin-api.md` §3; failing-first assertion in the existing palette keyword test for each module.
- [ ] T063 [P] Ask `endora-commerce-designer` for a UX audit of the checkbox, the report warnings and Recent imports against `.claude/skills/ux-laws/SKILL.md`; fold its findings in before merge.
- [ ] T064 PR-4 verification: `pnpm --filter admin run typecheck`, `lint`, the admin tests of `mod-import-export` and `mod-seo`, `pnpm run check:language`, the i18n ledger check (no hard-coded literal), `pnpm --filter admin run build`.

## Phase 7: Performance (PR-5)

- [ ] T065 [P] [US4] Bench `BT/perf/seo/seo-meta-sheet.bench.ts`: 50 000 rows (categories and CMS pages, two languages) — dry run and apply each ≤ 60 s (SC-003); record the numbers in the PR. Above the bound ⇒ stop and raise the BullMQ fallback of research R-10 with the architect before continuing.
- [ ] T066 [P] [US1] Bench `BT/perf/import_export/products-seo-import.bench.ts`: 30 000 products × 2 languages × title + description, dry run and apply ≤ 15 min each (SC-001); export of 50 000 products with SEO columns within the existing export's memory envelope.

## Phase 8: Documentation and upgrade note (PR-5)

- [ ] T067 [US1] Complete `IE/docs/import_export.md`: SEO columns table, cell values, the profile choice and its recurring-sync rationale, both new warnings, the SEO metadata sheet (columns, identity, cells, report, export, limits), the off state, and the Magento 2 mapping of `contracts/products-csv-seo.md` §7 and `contracts/seo-meta-sheet.md` §8 (with a query per store view in the 215 style); advise exporting the products file before an SEO migration import (FR-033).
- [ ] T068 [US4] Complete `SEO/docs/seo.md`: *Bulk import and export* (where each page type travels, who may write product SEO), *Undoing an import* (depth 20, conflicts), the public-surface table rows for `meta-imports`; note that category and CMS page overrides apply on the storefront as of the fixes of #2687 and #2688.
- [ ] T069 [P] Polish: update the cache entries and materialised files `PLD/modules/import_export.md` and `PLD/modules/seo.md` for every English change of T025, T036, T055, T067, T068; run `pnpm --filter backend run check:docs-translations`.
- [ ] T070 Upgrade note: add a section to `docs/docs/upgrading-an-instance/0.116.0.md` (or the page of the release then open) and its Polish copy under `PLD/upgrading-an-instance/`: **Operators** — products files can carry SEO; existing import profiles do **not** write SEO until *Allow SEO metadata columns* is ticked; the products export now carries SEO columns wherever a product holds its own value (spreadsheets that expect a fixed column set may need adjusting); the new SEO metadata sheet and undo; category and CMS page overrides — imported or entered in the admin — now take effect (fixed by #2687 and #2688, which this release also contains). **API clients** — `allowSeoColumns` on profiles, the two warning kinds, `POST /api/v1/admin/import/seo-meta`, `meta-imports` routes, `SEO_META_IMPORT_NOT_REVERTIBLE`; the product editor accepts a site-relative `ogImageUrl`. **Module authors** — `seoMetaOverrideReadPort`, `seoMetaOverrideCommandPort`, `importProducts({ writeSeo })`, `ScopedValuesExport.globalColumns`. No manual step: the migrations run with the release.
- [ ] T071 [P] Add `.changeset/2673-seo-metadata-docs.md` (`@endora-commerce/mod-import-export`, `@endora-commerce/mod-seo`: patch).
- [ ] T072 PR-5 verification: `pnpm --filter docs run build`; `pnpm --filter backend run check:module-docs`; `check:docs-translations`; `pnpm run check:naming && pnpm run check:language`; `pnpm --filter backend exec vitest run --config vitest.unit.config.ts test/unit/docs`.

## Phase 9: Release gate (PR-5)

- [ ] T073 Release-gate check (ruling OQ-1, plan.md § *Release gate*), before PR-5 is marked ready:
  (a) `gh issue view 2687 --json state,closedByPullRequestsReferences` and the same for 2688 — both
  `CLOSED` by merged PRs; (b) each fixing merge commit is an ancestor of PR-5's base
  (`git merge-base --is-ancestor <sha> origin/master`); (c) on the rebased branch, re-run
  `BT/contract/import_export/seo-meta-sheet.contract.test.ts` and a new assertion in it that an
  imported category override is the admin's *resolved* value (`GET /api/v1/admin/seo/meta/category/:id`,
  `sources.title = 'set'`) — failing before #2687, green after; (d) if #2688 added a cache of
  resolved category/CMS meta, add (test first) the invalidation the import and revert Commands owe
  it; (e) record (a)–(d) in the PR-5 body and add a checklist line *"216 release-gated on #2687 and
  #2688 — both merged"* to the open release PR's description. If either fix is not merged, PR-5 stays
  draft.
- [ ] T074 **Conditional — only if the owner waives the gate for a slip of #2687 or #2688**: write
  the FR-053 limitation (category and CMS page overrides, imported or entered in the admin, are
  stored but not yet applied, naming the open issue) into `SEO/docs/seo.md`, `IE/docs/import_export.md`,
  their Polish copies under `PLD/modules/`, and the upgrade note of T070; remove it again in the PR
  that ships the slipped fix. Skip this task otherwise.

## Dependencies & execution order

- PR-1 first. PR-2 and PR-3 depend only on PR-1 and can proceed in parallel (PR-3 touches no file
  PR-2 touches except `CON/seo.ts`, `SEO/src/backend/index.ts` and `seo-meta-override-read.ts` —
  merge PR-2 first, or rebase PR-3 on it). PR-4 needs PR-1 and PR-3. PR-5 last, and only after the
  fixes of #2687 and #2688 are on `master` (T073).
- Within a phase: contracts → failing test → implementation → generators → verification.
- MVP: PR-1 + PR-2 (US1, US2, US3, and US6 for products).

## Parallel examples

- PR-1: T003, T005, T006 in parallel; T012 beside T014; T022, T023, T024, T025 in parallel after T021.
- PR-3: T040 then T041 ‖ T042; T053, T054, T055 in parallel after T052.
- PR-4: T058, T059, T060, T061 are separate components and can be split across people.

## Requirement coverage

| FR | Tasks |
| --- | --- |
| FR-001, FR-002 | T012, T013, T022 |
| FR-003 | T005, T014, T016 |
| FR-004 | T019, T042 |
| FR-005, FR-006, FR-007 | T014 – T018 |
| FR-010 – FR-012 | T007 – T010, T058 |
| FR-011 | T018 |
| FR-013 | T014, T023 |
| FR-015 – FR-017 | T031 – T034 |
| FR-020 – FR-027 | T040 – T045, T050 – T052 |
| FR-028 | T050, T052 |
| FR-030 – FR-032 | T044, T046, T047, T049, T061 |
| FR-033 | T067 |
| FR-040 – FR-042 | T020, T035, T053, T058 |
| FR-050 | T024, T048, T054, T062, T069 |
| FR-051 | T062 |
| FR-052 | T025, T036, T055, T067 – T070 |
| FR-053 (release gate) | T073, T074 (conditional) |
| SC-001, SC-003 | T065, T066 |
| SC-002 | T034, T052 |
| SC-004 | T018, T023 |
| SC-005 | T046 |
| SC-006 | T035, T053 |

## Ruling traceability

Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override.

| Ruling | Tasks it shaped |
| --- | --- |
| OQ-1 — bugs #2687, #2688 fixed first; 216 release-gated | T055, T068, T070, T073, T074 |
| OQ-2 — ignore SEO columns with one warning naming them and the profile setting | T018, T021, T024, T059 |
| OQ-3 — no robots/canonical (feature issue #2689) | T012 (the refused headers) |
| OQ-4 — widen the product `ogImageUrl` to `ogImageUrlSchema` | T005, T070 |
| OQ-5 — whole-import undo for the sheet (last 20), none for products | T044, T046, T047, T067 |
| OQ-6 — `catalog:write` for the sheet, no new permission code | T050, T052 |
