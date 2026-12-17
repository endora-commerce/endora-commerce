# Implementation Plan: Bulk import and export of SEO metadata

**Branch**: `feat/216-seo-metadata-import-export` | **Date**: 2026-12-17 | **Spec**: [spec.md](./spec.md)
**Input**: Feature specification from `specs/216-seo-metadata-import-export/spec.md` (issue #2673)

## Summary

Product SEO metadata (title, description, Open Graph title, description, image URL) travels in the
products file as `seo:<field>`, `seo:<field>@<channel>` and `seo:<field>@<channel>/<language>`
columns — 214's scoped grammar, 174's cell encoding — written by `catalog`'s existing per-product
import Command through `seo`'s existing in-transaction write port, so a product's change stays one
audited Command. Writing them needs an import profile with **Allow SEO metadata columns** ticked;
without it the columns are ignored with a warning (also while `seo` is off), and the PIM connector
path keeps refusing them. Category and CMS page overrides travel in a new **SEO metadata** sheet
(`seo_meta`), one row per page and language, matched by `id` within type (214's ruling OQ-3) or by
key — the category's Global key, the CMS page's slug (213's keying) — imported through a new `seo`
aggregate command port in one reversible Command with whole-import undo (213's model), its pre-state
in a child table. The sheet merges only after bugs #2687 and #2688 are fixed (ruling OQ-1).

## Technical Context

**Language/Version**: TypeScript 5.x strict, Node.js ≥ 22.22.2 (repo baseline).
**Primary Dependencies**: existing only — Fastify, MikroORM (PostgreSQL), Zod, the platform Command
Bus and its reversible-operation contract (`@endora-commerce/platform/commands`), React 19 admin with
`@endora-commerce/admin-kit`. **No new runtime dependency** (`TextDecoder` is a Node global).
**Storage**: PostgreSQL — two new tables in `seo` (`seo_meta_imports`, `seo_meta_import_items`),
one new column in `import_export` (`import_profiles.allow_seo_columns`). No change to
`seo_meta_overrides`.
**Testing**: Vitest — co-located unit tests in the module packages, backend contract and integration
suites (`backend/test/{contract,integration}/{seo,import_export,catalog}/`), two perf benches,
admin component tests.
**Target Platform**: backend API; admin SPA. No storefront change of this feature's own; the sheet
announces its changes through the signal bug #2688 gives the SEO editor.
**Project Type**: modular monorepo; touched packages: `contracts`, `mod-seo`, `mod-import-export`,
`mod-catalog`, `mod-cms` (one read-port method), `mod-search` (skip SEO-only product events); `docs`
(Polish copies).
**Performance Goals**: SEO sheet dry run and apply of 50 000 rows ≤ 60 s each (SC-003); a products
file of 10 000 products × 2 languages with SEO columns (within 10 MiB), dry run and apply ≤ 5 min
each (SC-001); products export with SEO columns at 50 000 products within today's export memory (one
paged read of `seo` rows, R-5).
**Constraints**: a product row's SEO and catalog cells commit or roll back together; no SEO write
through a profile without the opt-in (SC-004); round trips write nothing (SC-002); off ⇒ as if
never installed, nothing deleted (SC-006); no file the export writes is refused by its own import
for its columns (FR-018).
**Scale/Scope**: per file ≤ 50 000 rows, ≤ 10 MiB, ≤ 500 columns (the products file's existing
caps); a migration larger than one file is imported in several files; undo depth 20 imports.

## Constitution Check

*GATE: passed before Phase 0; re-checked after Phase 1 design and after review of PR #2685 —
unchanged.*

| Principle | Verdict | How |
| --- | --- | --- |
| I Modular (NN) | Pass | `seo` owns the override rows, the import records, the import Command and undo; `catalog` owns the product write and the products file's scoped columns; `cms` owns page lookup by slug; `search` owns its subscriber's filter; `import_export` owns the CSV grammar, the adapters, the profile and its report schema. Cross-module only through ports: `seoMetaOverrideReadPort` / `seoMetaOverrideCommandPort` (new, `seo`), `seoProductMetaWritePort` (existing), `catalogBulkImportPort` (existing, additive option), `CmsPageReadPort.listBySlugs` (new method). No module reads another's table; no new binding dependency. |
| II API-first | Pass | Contracts first in `packages/contracts/src/seo.ts`, `import-export.ts` (`importExportImportReportSchema`), `catalog.ts`, `cms.ts`. All additive under `contract-surface.md`; `BulkImportReport` is not widened (`contracts/ports.md`). |
| III TDD (NN) | Pass | Every test is its own task before the implementation task it proves; each FR maps to a test (tasks.md § *Requirement coverage*). |
| IV YAGNI / deps | Pass | No dependency. No adapter registry, no column-contributor mechanism, no `channel` or `action` column on the sheet, no undo port method, no products undo, no purge worker, no setting. |
| V / VI / VIII | Pass | Tables `seo_meta_imports`, `seo_meta_import_items` plural snake_case; entity slug `seo_meta` (the centre's `FILENAME_RE` is `^[a-z][a-z0-9_]*$`); Command actions `seo_meta_override.import`, `seo_meta_override.import.revert`; English artefacts; `check:naming`, `check:language`. |
| VII SEO / performance | Pass | Product SEO reaches the storefront as an editor save does (event + outbox); the sheet announces as the editor does (#2688's signal). No sitemap effect; search skips SEO-only product events (it indexes no SEO field). Benches gate SC-001 and SC-003. |
| IX UI reuse | Pass | Profile checkbox, export choice and report entries in existing components; Recent imports on the admin-kit data table and dialog; designer review. |
| X Queues | Pass | No queue needed at the targets; if the apply bench exceeds 60 s the fallback is a BullMQ job behind the same port (research R-10), decided on measurement. |
| XI Tenancy (NN) | Pass | `seo_meta_overrides`, `seo_meta_imports`, `seo_meta_import_items`, `import_profiles` are `@GlobalEntity()` platform configuration; no tenant-scoped row is read or written; no "no-organization" path. The new entities are classified. |
| XII Channel scoping (NN) | Pass | Product SEO cells at a channel go through `catalog`'s `resolveRequestScope` (membership via the sanctioned accessor); orphans not exported. Category/CMS rows have no channel. No storefront read changes. A narrowed administrator (spec 202) keeps being refused the products file (`403`); the sheet carries no product and is allowed. |
| XIII Command Bus (NN) | Pass | Product SEO: inside `product.scoped_values.import` (one entry per product, SEO cells keyed, SEO in hook scopes). Sheet: `seo_meta_override.import` (counts + import id; pre-state in operation rows per `audit-state.md` §4), `seo_meta_override.import.revert`. Profile flag: `import_profile.update`. A dry run is a read. |
| XIV Entity-agnostic | Pass | The sheet is keyed by entity type; #2668 landing pages join by a type value. |
| XV Untouched core | Pass | No deployment names; an overlay can call the new ports. |
| XVI Palette | Pass | No new screen; existing actions `open-seo`, `open-import-export-center` gain English manifest `keywords` and Polish bundle words. |
| XVII Toggleable (NN) | Pass | `seo` off ⇒ products export omits SEO; a products import's SEO columns are ignored with a warning through a non-opted profile and refuse the file through an opted-in one (it asked for SEO it cannot have); sheet withdrawn (404), seo routes 503, profile flag hidden and kept, nothing deleted; back on ⇒ unchanged. Off-state tests per surface in each PR. |

*Performance & Scale Targets*: not adversely affected; SC-001 and SC-003 measured by bench.

## Decisions (summary of research.md)

| # | Question | Decision |
| --- | --- | --- |
| R-1 | What is SEO metadata | The five stored fields; robots/canonical not stored per page — feature issue #2689 (ruling OQ-3) |
| R-2 | Category/CMS overrides rendering | Not applied today (also admin-entered ones): bugs #2687, #2688, fixed first; the sheet's PRs merge only after them (ruling OQ-1) |
| R-3 | Where adapters live | `import_export` adapters; products SEO through `catalog`'s per-product Command; sheet through new `seo` ports |
| R-4 | Products grammar and opt-in | `seo:<field>` in the existing grammar; profile `allowSeoColumns`, off ⇒ ignored with warning (ruling OQ-2); `writeSeo` enforced by `catalog` too; SEO in hook scopes |
| R-5 | Products export | `catalog.exportScopedValues` adds SEO via `seoMetaOverrideReadPort`, same orphan rule; Global cell empty when no value; `columns=all\|catalog\|seo`; > 500 columns refused `422` |
| R-6 | Products write/audit/event | The save's steps inside the import Command; unchanged cells dropped; `seo` in `changedFields`; search skips SEO-only events |
| R-7 | Sheet format | Long format; `id` within type wins; key = category Global key (NFC, lower case) or CMS slug (`CmsPageReadPort.listBySlugs`); all non-deleted categories; products cell tokens; `NULL` refused |
| R-8 | Validation | Stored limits; `ogImageUrlSchema` (ruling OQ-4); warnings at 60/160; language as the editor (2–10), exact then unique case-insensitive match |
| R-9 | Sheet write/audit/undo | One reversible Command, `seo_meta_imports` + `seo_meta_import_items`, `applyUndo` reading by address, depth 20 (ruling OQ-5) |
| R-10 | Size and encoding | Per file: 50 000 rows (400 before the port), 10 MiB, 500 columns; UTF-8 fatal decode for every entity; BOM on the two exports |
| R-11 | Off-state | Ignore SEO columns without opt-in, refuse with it; withdraw sheet; keep everything |
| R-12 | Cross-cutting | Announce through #2688's signal; no sitemap/search effect; narrowed admins; no setting, no permission, keywords only |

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
├── import-export.ts           # profile allowSeoColumns, importExportImportReportSchema
├── catalog.ts                 # importProducts options.writeSeo, exportScopedValues({ columns }), globalColumns
├── cms.ts                     # CmsPageReadPort.listBySlugs
└── product-scoped-values.ts   # seo.ogImageUrl → ogImageUrlSchema

packages/modules/seo/
├── src/backend/entities/seo-meta-import.entity.ts, seo-meta-import-item.entity.ts   # new
├── src/backend/services/seo-meta-import.service.ts      # validation, key resolution, dry run
├── src/backend/services/seo-meta-override-read.ts       # read port implementation
├── src/backend/commands/seo-meta-import.commands.ts     # import + revert Commands, RevertHandlers, announcement
├── src/backend/routes.ts                                # meta-imports list + revert
├── src/backend/index.ts                                 # providePort ×2
├── src/admin/pages/SeoPage.tsx (+ components/RecentImports.tsx)
├── src/migrations/<scaffolded>_seo_meta_imports.ts
├── src/manifest.ts, i18n/{en,pl}.json, docs/seo.md

packages/modules/import_export/
├── src/backend/services/adapters/products-csv-grammar.ts   # seo:<field>
├── src/backend/services/adapters/products.adapter.ts       # opt-in, warnings, off-state, export columns
├── src/backend/services/adapters/seo-meta.adapter.ts       # new
├── src/backend/services/adapter.ts                         # AdapterImportReport, ports
├── src/backend/services/import-export-service.ts           # register adapter, report mapping
├── src/backend/routes.ts                                   # UTF-8 decode, static POST /import/seo_meta, ?columns, BOM
├── src/backend/entities/import-profile.entity.ts, commands/import-profile.commands.ts, services/import-profile.service.ts
├── src/admin/components/{ImportProfileDialog,ImportProfilesSection,ProductsImport}.tsx, pages/ImportExportPage.tsx
├── src/migrations/<scaffolded>_import_profile_allow_seo_columns.ts
├── src/manifest.ts, i18n/{en,pl}.json, docs/import_export.md

packages/modules/catalog/
├── src/backend/services/scoped-values-import.ts            # seo cells on the import path, hook scopes
├── src/backend/services/catalog-bulk-import.service.ts     # writeSeo option, export SEO cells, columns
├── src/backend/index.ts, src/manifest.ts                    # read-port edge, sentence

packages/modules/cms/      # listBySlugs on the read port
packages/modules/search/src/backend/services/search-event-subscriber.ts   # skip SEO-only product events

docs/i18n/pl/docusaurus-plugin-content-docs/current/modules/{seo,import_export}.md   # with each PR
docs/docs/upgrading-an-instance/<release>.md (+ Polish copy)
```

**Structure Decision**: no new module or package. Changes are owner-local in six packages plus the
Polish documentation copies. Generated artefacts (`composer:generate`, `manifests:generate`,
`pnpm install --lockfile-only`) are regenerated in every PR that adds a migration, entity, port,
error code or manifest edge.

## Phases (for tasks.md) → pull requests

| PR | Content | Depends on |
| --- | --- | --- |
| PR-1 | Contracts and centre report schema; UTF-8 refusal; profile flag (migration, entity, Commands, API); products grammar; `catalog` import path with `writeSeo` and hook scopes; search skip; products adapter opt-in / ignore / off-state; warnings; docs EN + PL | — |
| PR-2 | Products export with SEO columns (`seoMetaOverrideReadPort.listProductOverrides`, `catalog` export, `columns`, 500-column refusal, BOM); round trip; docs EN + PL | PR-1 |
| PR-3 | Release-gate check first; `cms.listBySlugs`; `seo` sheet backend: read/command ports, import service, import + revert Commands, the two tables, announcement, routes; `seo_meta` adapter, route and service mapping; docs EN + PL | PR-1 **and the fixes of #2687 and #2688 merged** (§ *Release gate*) |
| PR-4a | Products admin UI: profile checkbox, products report warnings, export column choice and the `422` sentence; designer review; docs EN + PL, products-only — **ungated** | PR-2 |
| PR-4b | Sheet admin UI: sheet import, Recent imports + undo; palette keywords; designer review; docs EN + PL — gated | PR-3, PR-4a |
| PR-5 | Perf benches; Magento 2 mapping pages EN + PL; upgrade-note section | PR-1 – PR-4b |

Phases 1–4 (US1, US3, US2, and US6 for products) are the MVP: product SEO in and out.
PR-4a gives them their admin UI, so a products-only release has the opt-in checkbox and the
export choice. PR-3/PR-4b add US4–US5. Off-state tests (US6) and Polish docs ship with the surface they cover in each
PR.

## Risks

- **Products import time** grows by one `readWithin` + `applyWithin` per product with SEO cells;
  measured by the products bench against SC-001.
- **Undo table size**: up to 50 000 items per import × 20 imports; measured by the sheet bench
  (data-model.md §3).
- **214 not yet on the instance**: duplicate category keys make `key` ambiguous; refused per row,
  and the export's `id` avoids it (Assumptions).
- **#2687 / #2688 slip** — PR-3 and PR-4b wait in draft; PR-1, PR-2 and PR-4a ship products-only. If the
  owner waives the gate, the docs limitation of FR-053 (the conditional task) is written in PR-3
  instead.

## Release gate

**Rulings dated 2026-12-17, made on the owner's behalf; owner informed, no override** (spec.md §
*Rulings*, OQ-1, **as amended 2026-12-17 on the owner's behalf, owner informed**): no release may
include the category/CMS sheet until #2687 (resolver ignores
language-scoped category/CMS rows) and #2688 (storefront does not render category/CMS SEO overrides)
are closed by merged fixes on `master`.

Releases are lockstep — `version:packages` consumes every pending changeset — so a sentence in a
changeset cannot hold code back. The gate is therefore a **merge** gate:

- PR-3 opens as draft and its first task is the gate check: both issues closed by merged PRs, the
  fixing commits ancestors of PR-3's base, a regression test that an override written through the
  editor's `PUT` resolves (fails without #2687's fix), and what #2688 ships (event or cache-tag
  invalidation) recorded for the announcement task. PR-3 stays draft until all pass.
- PR-4b (the sheet's admin UI) depends on PR-3 and so cannot merge earlier. PR-4a (the products
  admin UI) is split from it (review of PR #2685, G1) and follows PR-2 ungated, so a products-only
  release is not left without the opt-in checkbox or the export choice.
- PR-1, PR-2 and PR-4a (the products file and its admin UI; product SEO renders today) are not
  gated: they may merge and
  ship on their own. This is the amendment to OQ-1 — the review of PR #2685 proposed it, and it was
  ruled on the owner's behalf on 2026-12-17.
- The guard that stays: a release carrying PR-1/PR-2 without the fixes of #2687 and #2688 must not
  promise category or CMS page SEO import. PR-1/PR-2 changesets and docs fragments are worded as
  products-only (no mention of the sheet, categories or CMS pages as importable), and their
  verification tasks check that wording.
- If the owner waives the gate for a slip, the conditional task writes the documentation limitation
  of FR-053 into PR-3.

## Complexity Tracking

No constitution violation; no new runtime dependency (the default answer, Principle IV).

## Handoff summary (for `endora-commerce-dev`)

Implement tasks.md in PR order. PR-1 and PR-2 are ungated but products-only in every changeset and
docs fragment; PR-3 starts with its gate task and, with PR-4b, waits for #2687 and #2688; PR-4a follows PR-2
ungated. Keep the product SEO
write inside `product.scoped_values.import` (do not add an SEO Command per product); reuse the save's
`seoChangesOf`/`addSeoAudit` shape and put SEO into `importHookScopes`. The opt-in is enforced twice:
the products adapter drops SEO columns for a profile without `allowSeoColumns` (after validating
their headers), and `catalog` refuses SEO cells without `writeSeo`. Do not widen `BulkImportReport`;
the warnings live on the centre's `importExportImportReportSchema`. The sheet's undo uses
`applyUndo` with `readCurrent` by address and absence as `{ exists: false }`, its pre-state in
`seo_meta_import_items`. Do not assign migration numbers — scaffold with `migration:new`. The open
questions are ruled (spec.md § *Rulings*).
