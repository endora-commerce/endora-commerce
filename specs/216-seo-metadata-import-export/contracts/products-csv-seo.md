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
unknown header (ruling OQ-3; feature issue #2689).

## 2. Cells

| Cell | Effect |
| --- | --- |
| empty | no change |
| text | set; ≤ 160 (`title`, `ogTitle`), ≤ 400 (`description`, `ogDescription`), `ogImageUrl` ≤ 2 048 and `ogImageUrlSchema` (ruling OQ-4) — else field error `invalid` |
| `NULL` | the deliberately empty value (the product page uses its derived text there) |
| `INHERIT` | remove the own value; at Global field error `inherit_at_global` |
| `\NULL`, `\INHERIT` | the literal texts |

A cell at a channel the product is not sold in, or a language the channel does not offer, is field
error `SCOPE_INVALID`. A cell equal to the stored own value is no change (no write, no audit, no
announcement). A scope column and a mapped locale column writing the same field and scope refuse the
row (`IMPORT_CELL_CONFLICT`), as for other fields.

## 3. Who writes — the profile opt-in and the off state

| Profile `allowSeoColumns` | `seo` present | Result |
| --- | --- | --- |
| `false` | yes or no | SEO columns dropped after the header check; nothing of them is written or counted; one warning `{ kind: 'seo_columns_ignored', columns, cells, profileSetting: 'allowSeoColumns' }` (`cells` = non-empty cells); the rest of the file applies (ruling OQ-2) — a nightly sync keeps working while `seo` is off |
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

Each product row stays one `product.scoped_values.import` Command (`source: 'import_export'`). Its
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

## 6. Export

`GET /api/v1/admin/export/products.csv?columns=all|catalog|seo` (default `all`).

- While `seo` is present, `all` writes, after the fixed columns, the Global SEO columns (`seo:title`, …)
  at which any product holds an own Global value, then the scoped SEO columns among the other scoped
  columns in the existing order (field rank, field, channel code, channel language order). Cell: the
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
- The file begins with a UTF-8 byte order mark (`parseCsv` already strips one on import), so a
  spreadsheet opens it as UTF-8.

Round trip: export → import unchanged, through any profile ⇒ no write, no audit entry, no event. A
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
