# Research: Bulk import and export of SEO metadata

Measured against `origin/master` `f3825832ea`. Sibling specs read from `origin/feat/213-url-redirects`,
`origin/feat/214-category-url-keys` (PR #2679) and `origin/feat/215-product-reviews` (PR #2677).
Each decision is stated as decision → rationale → alternatives rejected.

## R-1 — What `seo` stores, and how it is scoped

**Finding** (`packages/modules/seo/src/backend/entities/seo-meta-override.entity.ts`,
`packages/contracts/src/seo.ts`): one table, `seo_meta_overrides`, `@GlobalEntity()`, with five
nullable value columns — `title` (160), `description` (400), `og_title` (160), `og_description`
(400), `og_image_url` (2 048) — addressed by (`entity_type` ∈ `product` | `category` | `cms_page`,
`entity_id`, `sales_channel_id?`, `locale?`).

- A **product** row sits at Global (no channel, no locale), Channel, or Channel × language; there is
  no language-only product row (feature 174, FR-010). On a product row `NULL` inherits and `''` is a
  deliberately empty override. Product rows are written **only** inside `catalog`'s save Command
  through `seoProductMetaWritePort` (`services/product-meta-write.ts`); the generic `PUT`/`DELETE`
  refuse a product (`refuseProductWrite` in `routes.ts`).
- A **category** or **CMS page** row sits at a language only; naming none is `en-US`; a channel is
  refused. Written by `seo_meta_override.upsert` / `.delete` Commands
  (`commands/seo-meta-override.commands.ts`, not reversible), `catalog:write`.
- Nothing per page stores robots or canonical: robots is the setting `seo.default_robots` per
  channel; canonical addresses come from URL keys (storefront `localizedAlternates`).

**Decision**: "SEO metadata" in this feature is the five columns. Robots and canonical are out of
scope (ruling OQ-3).

## R-2 — Two latent gaps found while reading (ruling OQ-1)

1. `walkSeoScopes(rows, address.channelId, walkLanguage, …)` is called with `channelId = null` and
   the language for a category or CMS page, and `scopeChain` then only looks for a row with neither
   channel nor locale (`meta-tag-resolver.service.ts`, `scopeChain`). Category and CMS rows always
   carry a locale, so the resolver returns the derived rule and `sources` say `derived` even when an
   override exists. The admin `GET /api/v1/admin/seo/meta/:entityType/:entityId` shows the override
   (`override`) beside a wrong `resolved`.
2. The storefront never asks `seo` about a category or CMS page:
   `storefront/app/(catalog)/c/[slug]/page.tsx` titles a category with its name;
   `storefront/app/(content)/[...slug]/page.tsx` uses `cms`'s own `meta` fields.

Both gaps affect **admin-entered overrides today**, not only imported ones: an operator's override
is saved, audited and silently ignored.

**Decision (ruling OQ-1, 2026-12-17)**: two bugs, filed as **#2687** (resolver) and **#2688**
(storefront rendering), each fixed in a small standalone PR **before** 216's implementation ships —
bugs come before features. 216 does not fix them and does not depend on them to build or test (the
sheet reads and writes rows, not resolved values), but it is **release-gated** on both
(plan.md § *Release gate*). The documentation limitation (spec FR-053) is written only if the gate
is waived for a slip.
**Alternatives rejected**: *fix both inside 216* — they are defects of shipped behaviour that hit
admin-entered overrides now and should not wait for a feature; *ship 216 first and document the
limitation* — it would invite operators to import thousands of texts that have no effect;
*drop categories and CMS from 216* — the export half (portability) is wanted regardless.

## R-3 — Where the adapters live

**Decision**:
- **Products file SEO columns**: no new adapter. The products adapter in `import_export`
  (`services/adapters/products.adapter.ts`, grammar in `products-csv-grammar.ts`) parses them and
  hands them to `catalog` as ordinary scoped cells (`ProductImportRow.cells`, field
  `seo:<field>`, already a `FieldPath` member in `packages/contracts/src/product-scope-model.ts`).
  `catalog`'s per-product Command `product.scoped_values.import`
  (`packages/modules/catalog/src/backend/services/scoped-values-import.ts`) writes them through
  `seoProductMetaWritePort` on its own `em`, exactly as its save Command does
  (`commands/scoped-values.commands.ts`, steps 4 and 8).
- **SEO sheet**: a new adapter `seo-meta.adapter.ts` in `import_export`, `owners: ['seo']`, which
  maps columns and calls two `seo` ports — `seoMetaOverrideReadPort` (export rows) and
  `seoMetaOverrideCommandPort` (validate, dry run, write) — declared `degrades-without` in
  `import_export`'s manifest.

**Rationale**: it is the shape D-74 gave the centre and the shape 213 (`url-redirects.adapter.ts`
over `urlRedirectRuleReadPort` / `urlRedirectRuleCommandPort`, research R-16) and 215
(`product-reviews.adapter.ts` over `productReviewImportPort`) chose: `import_export` owns the CSV
codec, header validation, row numbering and the entity registry; the owner validates against stored
data and writes in its own Command. For products, one product's change stays one Command and one
audit entry whatever families it touches — the property feature 174 built the save around.
**Alternatives rejected**:
- *A `seo`-owned products adapter or a column-contributor registry* (`seo` contributing
  `seo:*` columns to the products file): a second writer of a product in the same file, two audit
  entries per product row, two transactions that can half-apply, and a registry with one
  contributor (YAGNI). `catalog` already holds the `refuses-without` edge to
  `seoProductMetaWritePort`, so no coupling is added.
- *Category SEO in the categories file* (`seo:title[<locale>]` columns beside 214's `urlKey@…`):
  the categories file is `catalog`'s Command (`catalog.categories.import`, all-or-nothing); SEO rows
  are `seo`'s. Two owners in one file means one transaction across them or none. CMS pages have no
  file at all, and filter landing pages (#2668) would need a third.
- *Per-owner adapters in `seo`*: modules do not register adapters today — the list is a literal in
  `import-export-service.ts`; a registry is a change of the centre for one adapter (YAGNI; 213 and
  215 add theirs to the literal).

## R-4 — Products file: grammar, encoding and the profile opt-in

**Decision**:
- Grammar: `FIELD` in `products-csv-grammar.ts` gains
  `seo:(title|description|ogTitle|ogDescription|ogImageUrl)`; Global, Channel, Channel × language
  and source-locale forms all follow (scope sets are `ALL` in `PRODUCT_FIELD_SCOPE_SETS`). All five
  are text columns: read verbatim, formula guard both ways.
- The profile carries `allowSeoColumns: boolean` (default `false`). Without it, the adapter drops
  the SEO columns before planning and adds one warning `seo_columns_ignored` naming the profile setting, with the column names
  and the count of non-empty cells. With it, the cells go to `catalog` and the adapter passes
  `writeSeo: true` in `importProducts`' options; `catalog` refuses SEO cells (`not_supported`)
  unless that option is set, so the opt-in is enforced at the writer too (defence in depth).
- `integrationWritableField` is unchanged: the PIM connector path (`path: 'connector'`) keeps
  refusing `seo:*`.

**Rationale**: every products CSV upload already runs under an operator-created profile
(`requiresProfile`, `422 IMPORT_PROFILE_REQUIRED`); the profile is what tells a one-off migration
from a recurring file, so it is the natural home of the opt-in, and it is audited by the existing
`import_profile.update` Command. The question the issue left open — does an operator's upload need
the flag at all? — answers itself: there is no products CSV upload without a profile, and the same
operator uploads both kinds of file.
**Alternatives rejected**: *a permission code instead of a flag* — the same person runs both files;
*refuse the file without the flag* — breaks re-importing every export through existing profiles
(ruling OQ-2); *refuse changed cells* — a second compare path for one family; *no defence in the writer* —
a future caller of `catalogBulkImportPort` would bypass the opt-in silently.

## R-5 — Products file: export

**Decision**: `catalog`'s `exportScopedValues()` (`catalog-bulk-import.service.ts`) adds the SEO
cells while `seo` is present: it reads every product override through a new paged method on
`seo`'s read port and applies the same orphan rule it applies to its own cells (a channel the
product left, a language the channel dropped ⇒ not exported). Global SEO values, which have no fixed
column, travel in a new optional `globalColumns` member of `ScopedValuesExport`; the products adapter
writes them after the fixed header, then the scoped columns. Column order: `seo:title`,
`seo:description`, `seo:ogTitle`, `seo:ogDescription`, `seo:ogImageUrl`, after `catalog`'s own
ranked fields and attributes.

**Rationale**: the products file's scoped columns have one producer, which owns the orphan rule
that keeps a re-import a no-op (FR-114 of 174). A new optional member keeps the port's return type
compatible (`contract-surface.md`, `call` direction).
**Alternatives rejected**: *the products adapter reads `seo` directly* — the orphan rule would be
written twice; *nullable `channelId` on existing columns* — widens a published return type.

## R-6 — Products file: writing, auditing, events

**Decision**: in `planIntegrationCells` (path `import`, `writeSeo`), an `seo:<field>` cell is
validated with the save's own schema (`scopedValueChangesSchema.seo`), its scope with
`resolveRequestScope` (membership, offered languages), and collected per scope into SEO changes. In
`runScopedImport`'s Command: probe `effectiveState.isPresent('seo')` (absent ⇒ the SEO cells are
refused `not_supported`, the rest applies); `readWithin` the named fields; drop cells equal to what
is stored (FR-006); `applyWithin` the rest on the Command's `em`; add `seo:<field>@<scope>` before
and after to the audit entry (the save's `addSeoAudit` shape); add `seo` to `changedFields`, so
`product.updated.v1` and the outbox name it. The dry run (`planScopedImport`) runs the same
validation and the same unchanged check with `readWithin` on its read `em`.

**Rationale**: the save already does each step; reusing them makes the import take exactly the
editor's refusals (the guarantee feature 174 gives every other family).
**Alternatives rejected**: *a separate SEO Command per row* — two audit entries per product, and an
SEO refusal could not roll back the row's catalog cells.

## R-7 — The SEO sheet format

**Decision**: one row per (page, language) — `entity_type`, `id`, `key`, `language`, `title`,
`description`, `ogTitle`, `ogDescription`, `ogImageUrl`. `entity_type` ∈ `category` | `cms_page`.
Identity per 214's ruling OQ-3: `id` wins when present; else (`entity_type`, `key`) — the category's
Global URL key (`slug`), the CMS page's path (`cmsPageReadPort.findByPath`). Value columns use the
products file's cell encoding (`decodeCsvScopedCell` / `encodeCsvScopedCell`): empty = no change,
`INHERIT` = clear, `NULL` refused (`not_emptyable` — the editor's `PUT` requires `min(1)` or
`null`), formula guard both ways. Unknown header ⇒ whole file refused.

**Rationale**: a long format maps one row to one stored override, so the sheet needs no grammar per
entity type and #2668's landing pages can join by adding an `entity_type` value (and, if they are
channel-scoped, an additive `channel` column, spelt as in 213's file). Reusing the products file's
cell tokens keeps one vocabulary across the centre.
**Alternatives rejected**: *wide format* (`title[pl-PL]`, `title@*/pl-PL`) — `<field>[<locale>]`
already means "a source locale mapped by the profile" in the products file, and `@<channel>` has no
meaning for a language-only row; *a `channel` column now* — always empty (YAGNI); *an `action`
column* (213 has one) — "all fields `INHERIT`" already removes an override.

## R-8 — Validation

**Decision**:
- Lengths: the stored limits (R-1). Image URL: `ogImageUrlSchema` (http(s) without credentials, or
  a single-`/` path). Category/CMS rows: what `upsertSeoMetaOverrideRequestSchema` accepts. Product
  cells: the save's schema, widened for the image URL per ruling OQ-4.
- Display-length warnings: title > 60, description > 160 — the resolver's own `TITLE_MAX` /
  `DESCRIPTION_MAX`, moved to contracts as `SEO_TITLE_DISPLAY_LENGTH` and
  `SEO_DESCRIPTION_DISPLAY_LENGTH`. One warning per column `{ kind: 'seo_display_length', column,
  limit, rows, firstRows }` (≤ 20 row numbers), so 50 000 long titles cost one entry.
- Language: grammar `[A-Za-z]{2,3}(-[A-Za-z]{2})?` (the products grammar's `LANGUAGE`); a language
  no sales channel offers is written and warned (`language_not_offered`), because the editor's
  `PUT` accepts it too; spelling per spec *Edge Cases*.
- No robots values and no canonical guard: neither is stored (R-1, ruling OQ-3; feature issue #2689).

**Alternatives rejected**: *refuse > 60 / > 160* — the issue says warn, and the editor stores up to
160 / 400; *refuse control characters* — the editor accepts them; the two doors must agree.

## R-9 — The SEO sheet's write, audit and undo

**Decision**: `seoMetaOverrideCommandPort.importOverrides(rows, { dryRun, fileName, source })`.
Dry run: a read, no Command. Apply: one Command `seo_meta_override.import` (objectType
`seo_meta_import`, objectId = the import id): bulk upsert/delete of the accepted rows in one
transaction; a `seo_meta_imports` operation row holding counts and the platform's `RevertRecord[]`
(`@endora-commerce/platform/commands`, `reversible.ts`); audit `before: null`,
`after: { importId, created, updated, removed, unchanged, refused }`. Undo: Command
`seo_meta_override.import.revert` through `applyUndo` with handlers that treat "absent" as a state
(an override the import removed is restored; one it created and somebody removed since is
`missing`); audit `after: { importId, reverted, conflicts, undoStatus }`. Retention: the import
Command clears `revert_state` of every import beyond the 20 most recent (`revertible = false`); no
worker. Nothing changed ⇒ no operation row, `skipAudit`.

**Rationale**: 213's model (R-15, R-16) in the platform's existing reversible-operation contract
(the precedent is `catalog`'s bulk operations); `audit-state.md` §4 keeps pre-state out of the audit
entry; `SeoMetaOverride` is platform-global, so §5 would allow values, but 50 000 rows belong in the
operation row.
**Alternatives rejected**: *one Command per row* (50 000 audit entries, no whole undo); *undo from
the audit log* (refused by `audit-state.md` §4); *time-based retention with a purge worker* — a
count bound needs no queue.

## R-10 — Size and performance

**Decision**: SEO sheet ≤ 50 000 rows, body ≤ 10 MiB on a static route
`POST /api/v1/admin/import/seo-meta` (the products route's limit; the parametric route keeps the
server default). Keys resolve in bulk: categories through one `catalogCategoryReadPort.listAll()`
per run, CMS pages through `findByIds` and one `findByPath` per distinct key. Writes are batched
inside the one Command. Targets: dry run and apply of 50 000 rows ≤ 60 s each (SC-003), measured
by a bench before merge; if apply exceeds it, the fallback is a BullMQ job behind the same port
(Principle X), decided on the measurement — 213's rule.

## R-11 — Off-state (Principle XVII)

**Decision**:
- `seo` off ⇒ `catalog`'s export omits SEO (presence probe, D-44 shape); the products grammar
  refuses `seo:*` headers as a file error *"SEO is switched off: remove the column"* — the answer a
  never-installed `seo` would give (the column would be unknown), but with a reason; the adapter
  decides with `effectiveState.isPresent('seo')` before parsing.
- The SEO sheet: `owners: ['seo']` ⇒ withdrawn from `GET /import-export/entities`, `404` on its
  routes (the centre's existing rule). `seo`'s import list and undo routes answer `503
  MODULE_DISABLED` through the registration seam. Rows, import records and undo state are kept.
- The profile flag is kept; the admin dialog hides it while `seo` is not present.
- `catalog` or `cms` off ⇒ `seo` cannot be on (binding dependencies), so no further case.
- `import_export` off ⇒ `seo`'s import list and undo keep working (they are `seo`'s).

**Alternatives rejected**: *ignore SEO columns while off* — data in the file silently dropped,
unlike a never-installed `seo`.

## R-12 — Cache invalidation, settings, permissions, palette

- **Cache**: product SEO changes reach the storefront exactly as an editor save does — through
  `product.updated.v1` with `seo` in `changedFields` and `catalog`'s outbox. Category and CMS
  overrides are rendered nowhere yet (R-2); rendering them, and the cache invalidation that goes
  with it (the Redis lifecycle pub/sub pattern), is #2688's to design. If #2688 caches resolved
  category/CMS meta, the sheet's import Command must announce what it changed so that cache can
  drop it — checked by the release-gate task. No new event in 216 otherwise.
- **Settings**: none. Limits and the undo depth are constants in contracts; no secret.
- **Permissions**: none new. Products file: `catalog:read` / `catalog:write` as today. SEO sheet:
  `catalog:write` both ways (ruling OQ-6); the any-of gate in `import_export/src/backend/routes.ts` already
  contains it. Undo: `catalog:write`.
- **Palette**: no new screen, so no new action (Principle XVI is met by the existing `open-seo` and
  `open-import-export-center`); their `keywordsKey` bundles gain "SEO import", "SEO export",
  "meta" in both languages.
- **Tenancy**: `seo_meta_imports` is `@GlobalEntity()` (operator configuration of platform-global
  rows), classified for `check-entity-tenant-classification`; no tenant-scoped data is touched.

## R-13 — Consistency with 213, 214, 215

| Point | 213 | 214 | 215 | 216 |
| --- | --- | --- | --- | --- |
| Adapter home | `import_export`, owner ports | `import_export` (categories adapter) | `import_export`, owner port | `import_export`; owner ports for the sheet, `catalog` for products |
| Scope grammar | `channel` + `language` columns | `urlKey@<channel>[/<lang>]` | `channel` + `language` columns | products: `seo:<field>@<channel>[/<lang>]` (214's grammar); sheet: `language` column (213/215 style, no channel scope exists) |
| Identity | natural key; `id` export-only | `id` wins, export writes `id` (ruling OQ-3) | `source` + `external_id` | `id` wins, export writes `id` (214 OQ-3) |
| Cell tokens | — | `INHERIT`, `NULL` refused | — | `INHERIT`; `NULL` on products, refused on the sheet (as 214 refuses it for keys) |
| Refusals | per row, rest applies | per row / per cell | per row | per cell (products), per row / per cell (sheet) |
| Write | one `url_redirect.import` Command | one `catalog.categories.import` | Command per 500-row batch | one Command per product; one `seo_meta_override.import` |
| Undo | whole import, conflicts | — | none | sheet: whole import, conflicts; products: none |
| Off | entity withdrawn | — | entity withdrawn | sheet withdrawn; SEO columns refused / not exported |
| Docs | Magento-free | — | Magento 2 mapping | Magento 2 mapping |
