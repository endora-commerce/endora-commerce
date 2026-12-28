# Contract: SEO columns in the products file

Adapter: `packages/modules/import_export/src/backend/services/adapters/products.adapter.ts`; grammar
`products-csv-grammar.ts`; writer `catalog` (`catalogBulkImportPort.importProducts`,
`product.scoped_values.import`). Everything not named here is the products file of feature 174
(`packages/modules/import_export/docs/import_export.md` § *The products import*) and is unchanged,
including its limits: 50 000 rows, 500 columns, 10 MiB.

## 1. Columns

| Column | Scope | Example |
| --- | --- | --- |
| `seo:<field>` | Global | `seo:title` |
| `seo:<field>@<channel code>` | Channel | `seo:description@pl_b2b` |
| `seo:<field>@<channel code>/<language>` | Channel × language | `seo:title@pl_retail/pl-PL` |
| `seo:<field>[<locale>]`, `seo:<field>[<locale>\|<source channel>]` | where the profile maps the locale | `seo:title[pl_PL]` |

`<field>` ∈ `title`, `description`, `ogTitle`, `ogDescription`, `ogImageUrl`. Channel codes, languages
and duplicate detection follow the existing grammar (case-insensitive; an unknown channel, a language
the channel does not offer or a duplicate column refuses the whole file) — **whether or not the
columns are then ignored** (§3), so a file's validity never depends on the opt-in. Every SEO column is
a text column: read verbatim (never trimmed), formula guard both ways.

`robots`, `canonical` and any other `seo:<x>` are not columns: the whole file is refused as for any
unknown header (ruling OQ-3; feature issue #2689). *(2026-12-23, requirements from spec 220)*: "the
SEO columns" are exactly the rows of the column table (§1a); a family is accepted when the table has
it, so spec 220's PR-6 makes `seo:robots` and `seo:canonical` columns by adding rows, and `robots` /
`canonical` without the prefix stay unknown.

## 1a. The column table *(2026-12-23, requirements from spec 220)*

`SEO_PRODUCT_FILE_COLUMNS` (`packages/contracts/src/seo.ts`, `contracts/ports.md` §11). Each row
exists at Global, Channel and Channel × language and as source-locale columns (the scope set `ALL` of
its family in `PRODUCT_FIELD_SCOPE_SETS`). The reader and the check are `seo`'s binding of the row's
`field` (`seo-file-columns.ts`); "own value" below is `SeoProductMetaOwnValue`.

| Pos. | Column (family) | `field` | Reader (export cell from the stored own value) | Check (import cell; refusal code) | `NULL` | Added by |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `seo:title` | `title` | text as stored; `''` ⇒ `NULL`; none ⇒ `INHERIT` (scoped) / empty (Global) | ≤ 160 else `too_long`; `INHERIT` at Global `inherit_at_global` | allowed — the deliberately empty value | 216 |
| 2 | `seo:description` | `description` | as `seo:title` | ≤ 400 else `too_long`; `inherit_at_global` | allowed | 216 |
| 3 | `seo:ogTitle` | `ogTitle` | as `seo:title` | ≤ 160 else `too_long`; `inherit_at_global` | allowed | 216 |
| 4 | `seo:ogDescription` | `ogDescription` | as `seo:title` | ≤ 400 else `too_long`; `inherit_at_global` | allowed | 216 |
| 5 | `seo:ogImageUrl` | `ogImageUrl` | as `seo:title` | ≤ 2 048 else `too_long`; `ogImageUrlSchema` without credentials else `unsafe_url`; `inherit_at_global` | allowed | 216 |
| 6 | `seo:robots` | `robots` | the stored token as stored; none ⇒ `INHERIT` / empty | spec 220 (`specs/220-page-robots-canonical/contracts/import-export-columns.md` §2) | refused `not_emptyable` | spec 220 PR-6 |
| 7 | `seo:canonical` | `canonical` | the stored cell as written (`self`, `<type>:<uuid>`, the path) — never the address it resolves to | spec 220 — the cell's problems, `target_self`, `target_missing` (needs: the target page, one lookup per page type per batch) | refused `not_emptyable` | spec 220 PR-6 |

Displayed-length warnings: `title` 60, `description` 160 (`displayLength`). Rows 6–7 are not part of
216; they are shown so PR-6 adds them to this table and to `seo`'s bindings, and widens `seo`'s product
write port to store them (`readWithin` / `applyWithin` throw on a field outside the five, review of
#2959; `contracts/ports.md` §11.4); no consumer changes.

## 2. Cells

| Cell | Effect |
| --- | --- |
| empty | no change |
| text | set; ≤ 160 (`title`, `ogTitle`), ≤ 400 (`description`, `ogDescription`), `ogImageUrl` ≤ 2 048 and `ogImageUrlSchema` (ruling OQ-4) — else field error `too_long` / `unsafe_url` (*2026-12-23*: was `invalid`; the check's reason, §2a) |
| `NULL` | the deliberately empty value (the product page uses its derived text there) — for a row whose `nullCell` is `empty_value`; `not_emptyable` otherwise (§1a) |
| `INHERIT` | remove the own value; at Global field error `inherit_at_global` |
| `\NULL`, `\INHERIT` | the literal texts |

A cell at a channel the product is not sold in, or a language the channel does not offer, is field
error `SCOPE_INVALID`. A cell equal to the stored own value is no change (no write, no audit, no
announcement). A scope column and a mapped locale column writing the same field and scope refuse the
row (`IMPORT_CELL_CONFLICT`), as for other fields.

## 2a. The check step *(2026-12-23, requirements from spec 220)*

Each SEO cell is checked on its own **before** anything of its row is written, in the dry run and the
run alike: `catalog`'s `importProducts` calls `seoProductMetaWritePort.checkCells` once per call for
every SEO cell of the call's rows (`contracts/ports.md` §11.3), and the products adapter makes calls of
at most 1 000 rows. `planImport` / `planIntegrationCells` stay pure. A refused cell is a field error
`{ rowNumber, column, code }` whose `code` is the check's reason as text; the row's other cells — SEO
and catalog — apply. Stored-data checks (spec 220's canonical target) look up once per page type per
call. A value the check accepted but the write refuses (stored data changed between the two) refuses
that product's row as any other write-time refusal.

## 3. Who writes — the profile opt-in and the off state

| Profile `allowSeoColumns` | `seo` present | Result |
| --- | --- | --- |
| `false` | yes or no | SEO columns — every family of §1a, spec 220's included (FR-067) — dropped after the header check; nothing of them is written or counted; one warning `{ kind: 'seo_columns_ignored', columns, cells, profileSetting: 'allowSeoColumns' }` (`cells` = non-empty cells); the rest of the file applies (ruling OQ-2) — a nightly sync keeps working while `seo` is off |
| `true` | yes | cells handed to `catalog` with `importProducts(rows, { dryRun, writeSeo: true })` |
| `true` | no | whole file refused: `400 VALIDATION_FAILED`, `details[] = { path: 'header', issue: '<column>: SEO is switched off; remove the column or use a profile that does not allow SEO columns' }` per SEO column |

`catalog` refuses every SEO cell `not_supported` unless `writeSeo: true`; while `seo` is not
effectively present at the Command it refuses them `not_supported` too, and the row's other cells
apply. The PIM connector path (`catalogProductCommandPort.applyScopedValues`) is unchanged and
refuses SEO cells `not_supported`.

A narrowed administrator (spec 202, `refusedToNarrowedProductScopes`) is refused the products import
and export with `403`, as today, whatever the columns.

## 4. Report additions — the centre's report, not `BulkImportReport`

`BulkImportReport` (the return type of `catalogBulkImportPort.importProducts`) is **unchanged**. The
two warnings are the adapter's and travel on `import_export`'s own `AdapterImportReport` →
`ImportReport`, described by the new centre response schema `importExportImportReportSchema`
(`contracts/ports.md` §5):

```json
{
  "warnings": [
    { "kind": "seo_display_length", "column": "seo:title@pl_retail/pl-PL", "limit": 60, "rows": 412, "firstRows": [2, 7, 9] },
    { "kind": "seo_columns_ignored", "columns": ["seo:title", "seo:description@pl_b2b"], "cells": 1830, "profileSetting": "allowSeoColumns" }
  ],
  "cellCounts": [{ "column": "seo:description@pl_b2b", "null": 3, "inherit": 12 }]
}
```

`seo_display_length`: `title` columns over 60 characters, `description` columns over 160; computed
by the adapter on the cells it hands on (so not for ignored columns); `firstRows` ≤ 20, spreadsheet
row numbers (the service applies the +2 shift). Never a refusal.

## 5. Audit, hooks and events

Each product row stays one `product.scoped_values.import` Command (`source: 'import_export'`); its
SEO write is `readWithin` / `applyWithin` on the Command's `em` with the save's `addSeoAudit`. Its
audit entry adds, per written SEO cell, `seo:<field>@<scope>` to `before.cells` and `after.cells`
(the save's `addSeoAudit` keys: `G`, `C:<channelId>`, `CL:<channelId>/<language>`), and `seo` to
`after.changedFields`. Its hook data (`importHookScopes`) carries `seo:<field>` in each scope's
`after` and `seo` in `changedFields`, exactly as the save's hook data does
(`scoped-values.commands.ts`), so field rules and command hooks see the same SEO cells from the
editor and from the file. `product.updated.v1` carries `changedFields` including `seo`; the outbox
data is the save's.

`search` indexes no SEO field, so its `product.updated.v1` subscriber skips an event whose
`changedFields` are only `seo`: a 30 000-product SEO import queues no re-index. `seo`'s own sitemap
subscriber already ignores `seo` (`marksSitemapStale`). Other subscribers are unchanged.
*(2026-12-23, requirements from spec 220)*: OQ-7 is ruled B (2026-12-23, spec.md § *Rulings*): the
row Command's `changedFields`, audit `after.changedFields` and hook data name `seo:<field>` beside `seo`
for each SEO field written (`['name', 'seo', 'seo:title']`), as the editor's save does; the search skip
reads "every changed field is `seo` or `seo:<field>`"; spec 220's directive handler narrows to
`seo:robots` / `seo:canonical`.

## 6. Export

`GET /api/v1/admin/export/products.csv?columns=all|catalog|seo` (default `catalog`).

*(The byte order mark: since #3046 every export has one, the default products export included.)*

*(Coordinator ruling 2026-12-23, option A — supersedes "default `all`" and the unconditional byte order
mark below)*: the default, `catalog`, is byte for byte the export before 216 with `seo` on or off — no
byte order mark, no SEO column. `all` and `seo` add the SEO columns and start with a UTF-8 byte order
mark. See spec.md § *Rulings*.

- While `seo` is present, `all` writes, after the fixed columns, the Global SEO columns (`seo:title`, …)
  at which any product holds an own Global value, then the scoped SEO columns among the other scoped
  columns in the existing order (field rank, field, channel code, channel language order).
  *(2026-12-23, requirements from spec 220 — supersedes the order of the last clause)*: the columns
  come from the table (§1a): Global SEO columns (`globalColumns`) by position after the fixed columns;
  then `catalog`'s scoped columns (`columns`) as today; then every scoped SEO column
  (`seoScopedColumns`) by position, channel code, and the channel scope before its languages. A
  stored value whose `field` has no row in the table is not exported (it has no column to re-import
  into) and is left untouched by the re-import. Cell: the
  own value; `NULL` for `''`; where the product holds none — **`INHERIT` in a Channel or Channel ×
  language column, an empty cell in a Global column** (Global has nothing to inherit from, and the
  import refuses `INHERIT` there).
- `catalog` = today's file (no SEO column). `seo` = `sku` plus the SEO columns only.
- Width: `all` is refused `422 IMPORT_EXPORT_TOO_MANY_COLUMNS`, `details: { columns, limit: 500 }`,
  with a sentence offering the partial exports, **only when the SEO columns take it past 500** —
  i.e. the same file without SEO columns has ≤ 500. `seo` is refused the same way above 500.
  `catalog` is never refused for its width: it is today's export, unchanged, and an instance whose
  catalog columns alone exceed 500 keeps getting it (and `all`, which then carries SEO as well) as
  today — 216 does not introduce a refusal where there was none.
- Own values at a channel the product left or a language the channel dropped are not exported.
- With `seo` absent: no SEO column; `columns=seo` answers `400` (not an option of this deployment).
- `columns` belongs to the products export only. Other entities' exports ignore it, as the export
  route ignores every query parameter today.
- `all` and `seo` begin with a UTF-8 byte order mark (`parseCsv` already strips one on import), so a
  spreadsheet opens them as UTF-8; `catalog`, the default, does not (ruling 2026-12-23).

Round trip: export → import unchanged, through any profile ⇒ no write, no audit entry, no event.
*(2026-12-23, requirements from spec 220)*: including product scopes whose row holds only values of
later columns or values without a column — `listProductOverrides` lists every stored row, each column
is written as stored (a canonical as its stored cell), and `seo`'s write rule never removes a row that
still holds a value (FR-063, FR-064). A
file over 10 MiB is re-imported in row slices, each keeping the header.

## 7. Magento 2 mapping (for the documentation)

| Magento 2 | Column |
| --- | --- |
| `catalog_product_entity_varchar` `meta_title`, `store_id = 0` | `seo:title` |
| the same, `store_id = <store view>` | `seo:title@<channel>/<language>` (the store view's channel and its locale from `core_config_data` `general/locale/code`) |
| `meta_description` (`catalog_product_entity_text` or `_varchar` by version) | `seo:description…` |
| `meta_keyword` | — (not stored; search engines ignore it) |

Run the export query per store view, or use source-locale columns `seo:title[pl_PL]` and map the
locales in the profile.
