# Implementation Plan: Bulk import and export of SEO metadata

**Branch**: `feat/216-seo-metadata-import-export` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `specs/216-seo-metadata-import-export/spec.md` (issue #2673)

## Summary

Product SEO metadata (title, description, Open Graph title, description, image URL) travels in the
products file as `seo:<field>`, `seo:<field>@<channel>` and `seo:<field>@<channel>/<language>`
columns — 214's scoped grammar, 174's cell encoding — written by `catalog`'s existing per-product
import Command through `seo`'s existing in-transaction write port, so a product's change stays one
audited Command. Writing them needs an import profile with **Allow SEO metadata columns** ticked;
without it the columns are ignored with a warning, and the PIM connector path keeps refusing them.
Category and CMS page overrides travel in a new **SEO metadata** sheet (`seo-meta`), one row per
page and language, matched by `id` (214's ruling OQ-3), imported through a new `seo` aggregate
command port in one reversible Command with whole-import undo (213's model). With `seo` off, SEO
columns are not exported and refused on import, and the sheet is withdrawn.

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.22.2 (repo baseline).
**Primary Dependencies**: existing only — Fastify, MikroORM (PostgreSQL), Zod, the platform Command
Bus and its reversible-operation contract (`@endora-commerce/platform/commands`), React 19 admin with
`@endora-commerce/admin-kit`. **No new runtime dependency.**
**Storage**: PostgreSQL — one new table in `seo` (`seo_meta_imports`), one new column in
`import_export` (`import_profiles.allow_seo_columns`). No change to `seo_meta_overrides`.
**Testing**: Vitest — co-located unit tests in the module packages, backend contract and integration
suites (`backend/test/{contract,integration}/{seo,import_export,catalog}/`), one perf bench
(`backend/test/perf/seo/`), admin component tests.
**Target Platform**: backend API; admin SPA. No storefront change; release-gated on bugs #2687 and #2688 (ruling OQ-1).
**Project Type**: modular monorepo; touched packages: `contracts`, `mod-seo`, `mod-import-export`,
`mod-catalog`; `docs` (Polish copies).
**Performance Goals**: SEO sheet dry run and apply of 50 000 rows ≤ 60 s each (SC-003); products
file with SEO columns for 30 000 products × 2 languages, dry run and apply ≤ 15 min each (SC-001);
products export with SEO columns at 50 000 products within today's export memory (one paged read of
`seo` rows, R-5).
**Constraints**: a product row's SEO and catalog cells commit or roll back together; no SEO write
through a profile without the opt-in (SC-004); round trips write nothing (SC-002); off ⇒ as if
never installed, nothing deleted (SC-006).
**Scale/Scope**: ≤ 50 000 rows per file, ≤ 10 MiB per body; undo depth 20 imports.

## Constitution Check

*GATE: passed before Phase 0; re-checked after Phase 1 design — unchanged.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | `seo` owns the override rows, the import record, the import Command and undo; `catalog` owns the product write and the products file's scoped columns; `import_export` owns the CSV grammar, the adapters and the profile. Cross-module only through ports: `seoMetaOverrideReadPort` / `seoMetaOverrideCommandPort` (new, `seo`), `seoProductMetaWritePort` (existing), `catalogBulkImportPort` (existing, additive option). No module reads another's table; no new binding dependency. |
| II API-first | Pass | Contracts first in `packages/contracts/src/seo.ts`, `import-export.ts`, `catalog.ts`: port interfaces, row and report schemas, profile schema, constants. All additive. |
| III TDD (NN) | Pass | Every task pair in tasks.md is failing test → implementation; each FR maps to a test (tasks.md § *Requirement coverage*). |
| IV YAGNI / deps | Pass | No dependency. No adapter registry, no column-contributor mechanism, no `channel` or `action` column on the sheet, no undo port method, no products undo, no purge worker, no setting. |
| V / VI / VIII | Pass | Table `seo_meta_imports` plural snake_case; entity slug `seo-meta` (the centre's kebab slugs, `url-redirects`, `product-reviews`); Command actions `seo_meta_override.import`, `seo_meta_override.import.revert` (the existing `seo_meta_override.*` family); English artefacts; `check:naming`, `check:language`. |
| VII SEO / performance | Pass | Product SEO reaches the storefront as an editor save does (event + outbox). Perf bench gates the sheet (SC-003). Catalog volume target respected: export reads `seo` rows paged, import stays per product. |
| IX UI reuse | Pass | Profile checkbox and report entries in existing components; Recent imports on the admin-kit data table and dialog; designer review. |
| X Queues | Pass | No queue needed at the targets; if the apply bench exceeds 60 s the fallback is a BullMQ job behind the same port (research R-10), decided on measurement. |
| XI Tenancy (NN) | Pass | `seo_meta_overrides`, `seo_meta_imports`, `import_profiles` are `@GlobalEntity()` platform configuration; no tenant-scoped row is read or written; no "no-organization" path. The new entity is classified. |
| XII Channel scoping (NN) | Pass | Product SEO cells at a channel go through `catalog`'s `resolveRequestScope` (membership via the sanctioned accessor); orphans not exported. Category/CMS rows have no channel. No storefront read changes. Cross-channel test: a cell at a channel the product is not in is refused, and its value never appears in another channel's export column. |
| XIII Command Bus (NN) | Pass | Product SEO: inside `product.scoped_values.import` (one entry per product, SEO cells keyed). Sheet: `seo_meta_override.import` (counts + import id; pre-state in the operation row per `audit-state.md` §4), `seo_meta_override.import.revert`. Profile flag: `import_profile.update`. A dry run is a read. |
| XIV Entity-agnostic | Pass | The sheet is keyed by entity type; #2668 landing pages join by a type value. |
| XV Untouched core | Pass | No deployment names; an overlay can call the new ports. |
| XVI Palette | Pass | No new screen; existing actions `open-seo`, `open-import-export-center` gain keywords (en + pl). |
| XVII Toggleable (NN) | Pass | `seo` off ⇒ products export omits SEO, products import with SEO headers refused as a file, sheet withdrawn (404), seo routes 503, profile flag hidden and kept, nothing deleted; back on ⇒ unchanged. Off-state tests per surface (T-numbers in tasks.md Phase 7). |

*Performance & Scale Targets*: not adversely affected; SC-001 and SC-003 measured by bench.

## Decisions (summary of research.md)

| # | Question | Decision |
| --- | --- | --- |
| R-1 | What is SEO metadata | The five stored fields; robots/canonical not stored per page — feature issue #2689 (ruling OQ-3) |
| R-2 | Category/CMS overrides rendering | Not applied today (also admin-entered ones): bugs #2687, #2688, fixed first; 216 release-gated on them (ruling OQ-1) |
| R-3 | Where adapters live | `import_export` adapters; products SEO through `catalog`'s per-product Command; sheet through new `seo` ports |
| R-4 | Products grammar and opt-in | `seo:<field>` in the existing grammar; profile `allowSeoColumns`, off ⇒ ignored with warning (ruling OQ-2); `writeSeo` enforced by `catalog` too |
| R-5 | Products export | `catalog.exportScopedValues` adds SEO via `seoMetaOverrideReadPort`, same orphan rule; `globalColumns` |
| R-6 | Products write/audit/event | The save's steps inside the import Command; unchanged cells dropped; `seo` in `changedFields` |
| R-7 | Sheet format | Long format, `id` wins, products cell tokens, `NULL` refused |
| R-8 | Validation | Stored limits; `ogImageUrlSchema` (ruling OQ-4); warnings at 60/160; language warning |
| R-9 | Sheet write/audit/undo | One reversible Command, `seo_meta_imports`, `applyUndo`, depth 20 (ruling OQ-5) |
| R-10 | Size | 50 000 rows, 10 MiB static route, bench |
| R-11 | Off-state | Refuse SEO headers, withdraw sheet, keep everything |
| R-12 | Cross-cutting | No cache work (product path already invalidates), no setting, no permission, keywords only |

## Project Structure

### Documentation (this feature)

```text
specs/216-seo-metadata-import-export/
├── spec.md
├── plan.md
├── research.md
├── data-model.md
├── quickstart.md
├── contracts/
│   ├── products-csv-seo.md
│   ├── seo-meta-sheet.md
│   ├── ports.md
│   └── admin-api.md
├── checklists/requirements.md
└── tasks.md
```

### Source Code (repository root)

```text
packages/contracts/src/
├── seo.ts                     # ports, sheet row/report schemas, constants, import list/revert schemas
├── import-export.ts           # profile allowSeoColumns, BulkImportReport warning kinds
├── catalog.ts                 # CatalogBulkImportPort options.writeSeo, ScopedValuesExport.globalColumns
└── product-scoped-values.ts   # seo.ogImageUrl → ogImageUrlSchema

packages/modules/seo/
├── src/backend/entities/seo-meta-import.entity.ts       # new
├── src/backend/services/seo-meta-import.service.ts      # validation, key resolution, dry run
├── src/backend/services/seo-meta-override-read.ts       # read port implementation
├── src/backend/commands/seo-meta-import.commands.ts     # import + revert Commands, RevertHandlers
├── src/backend/routes.ts                                # meta-imports list + revert
├── src/backend/index.ts                                 # providePort ×2
├── src/admin/pages/SeoPage.tsx (+ components/RecentImports.tsx)
├── src/migrations/<scaffolded>_seo_meta_imports.ts
├── src/manifest.ts, i18n/{en,pl}.json, docs/seo.md

packages/modules/import_export/
├── src/backend/services/adapters/products-csv-grammar.ts   # seo:<field>
├── src/backend/services/adapters/products.adapter.ts       # opt-in, warnings, off refusal, export columns
├── src/backend/services/adapters/seo-meta.adapter.ts       # new
├── src/backend/services/import-export-service.ts           # register adapter
├── src/backend/routes.ts                                   # static POST /import/seo-meta
├── src/backend/entities/import-profile.entity.ts, commands/import-profile.commands.ts, services/import-profile.service.ts
├── src/admin/components/{ImportProfileDialog,ImportProfilesSection,ProductsImport}.tsx, pages/ImportExportPage.tsx
├── src/migrations/<scaffolded>_import_profile_allow_seo_columns.ts
├── src/manifest.ts, i18n/{en,pl}.json, docs/import_export.md

packages/modules/catalog/
├── src/backend/services/scoped-values-import.ts            # seo cells on the import path
├── src/backend/services/catalog-bulk-import.service.ts     # writeSeo option, export SEO cells
├── src/backend/index.ts, src/manifest.ts                    # read-port edge, sentence

docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/{seo,import_export}.md
docs/docs/upgrading-an-instance/<release>.md (the release PR's note; this feature supplies the paragraph)
```

**Structure Decision**: no new module or package. Changes are owner-local in four packages plus the
Polish documentation copies. Generated artefacts (`composer:generate`, `manifests:generate`,
`pnpm install --lockfile-only`) are regenerated in every PR that adds a migration, entity, port,
error code or manifest edge.

## Phases (for tasks.md) → pull requests

| PR | Content | Depends on |
| --- | --- | --- |
| PR-1 | Contracts; profile flag (migration, entity, Commands, API); products grammar; `catalog` import path with `writeSeo`; products adapter opt-in/ignore/off refusal; warnings | — |
| PR-2 | Products export with SEO columns (`seoMetaOverrideReadPort.listProductOverrides`, `catalog` export, adapter columns); round trip | PR-1 |
| PR-3 | `seo` sheet backend: read/command ports, import service, import + revert Commands, `seo_meta_imports`, routes; `seo-meta` adapter and route | PR-1 (contracts) |
| PR-4 | Admin: profile checkbox, products report warnings, sheet import UI, Recent imports + undo on the SEO screen; palette keywords; designer review | PR-1, PR-3 |
| PR-5 | Docs EN + PL (`import_export`, `seo`, Magento 2 mapping), upgrade-note paragraph, perf benches, release-gate check | all + fixes of #2687 and #2688 on `master` (§ *Release gate*) |

Phases 1–3 (US1, US3, US2) are the MVP: product SEO in and out. PR-3/PR-4 add US4–US5. Off-state
tests (US6) ship with the surface they cover in each PR.

## Risks

- **Products import time** grows by one `readWithin` + `applyWithin` per product with SEO cells;
  measured by T066 against SC-001 before PR-5 merges.
- **214 not yet on the instance**: duplicate category slugs make `key` ambiguous; refused per row,
  and the export's `id` avoids it (Assumptions).
- **#2687 / #2688 slip** — 216 cannot reach a release until both are fixed; if the owner waives the
  gate, the docs limitation of FR-053 (task T074) is written instead.

## Release gate

**Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override** (spec.md §
*Rulings*, OQ-1). 216's implementation PRs may merge to `master` in any state of the bugs, but **no
release may include 216 until #2687 (resolver ignores language-scoped category/CMS rows) and #2688
(storefront does not render category/CMS SEO overrides) are closed by merged fixes on `master`**.

- PR-5 (docs, upgrade note) is the last 216 PR and merges only after both fixes are on `master`;
  task T073 checks it (`gh issue view 2687 --json state`, the same for 2688, and the fixing
  commits reachable from the PR's base) and records the result in the PR body.
- Until then each 216 changeset says *"Not to be released before #2687 and #2688"* in its body, and
  the release PR's author checks both issues (T073's checklist line in the release PR).
- After the fixes land, T073 also re-runs the sheet's round-trip contract test on the rebased branch
  and confirms that an imported category override now shows in the admin's *resolved* value and on
  the storefront category page; if #2688 introduced a cache of resolved category/CMS meta, T073 adds
  the invalidation the import Command owes it before PR-5 merges.
- If the gate is waived for a slip, T074 (conditional) writes the documentation limitation of
  FR-053.

## Complexity Tracking

No constitution violation; no new runtime dependency (the default answer, Principle IV).

## Handoff summary (for `endora-commerce-dev`)

Implement tasks.md in PR order. Keep the product SEO write inside `product.scoped_values.import`
(do not add an SEO Command per product); reuse the save's `seoChangesOf`/`addSeoAudit` shape. The
opt-in is enforced twice: the products adapter drops SEO columns for a profile without
`allowSeoColumns`, and `catalog` refuses SEO cells without `writeSeo`. The sheet's undo uses
`applyUndo` with handlers that model absence as `{ exists: false }`. Do not assign migration
numbers — scaffold with `migration:new`. The open questions are ruled (spec.md § *Rulings*); the
release gate on #2687 and #2688 is T073's to check before PR-5 merges.
