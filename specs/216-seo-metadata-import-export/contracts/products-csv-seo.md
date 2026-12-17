# Contract: SEO columns in the products file

Adapter: `packages/modules/import_export/src/backend/services/adapters/products.adapter.ts`; grammar
`products-csv-grammar.ts`; writer `catalog` (`catalogBulkImportPort.importProducts`,
`product.scoped_values.import`). Everything not named here is the products file of feature 174
(`packages/modules/import_export/docs/import_export.md` § *The products import*) and is unchanged.

## 1. Columns

| Column | Scope | Example |
| --- | --- | --- |
| `seo:<field>` | Global | `seo:title` |
| `seo:<field>@<channel code>` | Channel | `seo:description@pl_b2b` |
| `seo:<field>@<channel code>/<language>` | Channel × language | `seo:title@pl_retail/pl-PL` |
| `seo:<field>[<locale>]`, `seo:<field>[<locale>\|<source channel>]` | where the profile maps the locale | `seo:title[pl_PL]` |

`<field>` ∈ `title`, `description`, `ogTitle`, `ogDescription`, `ogImageUrl`. Channel codes, languages
and duplicate detection follow the existing grammar (case-insensitive; an unknown channel, a language
the channel does not offer or a duplicate column refuses the whole file). Every SEO column is a text
column: read verbatim (never trimmed), formula guard both ways.

`robots`, `canonical` and any other `seo:<x>` are not columns: the whole file is refused as for any
unknown header.

## 2. Cells

| Cell | Effect |
| --- | --- |
| empty | no change |
| text | set; ≤ 160 (`title`, `ogTitle`), ≤ 400 (`description`, `ogDescription`), `ogImageUrl` ≤ 2 048 and `ogImageUrlSchema` — else field error `invalid` |
| `NULL` | the deliberately empty value (the product page uses its derived text there) |
| `INHERIT` | remove the own value; at Global field error `inherit_at_global` |
| `\NULL`, `\INHERIT` | the literal texts |

A cell at a channel the product is not sold in, or a language the channel does not offer, is field
error `SCOPE_INVALID`. A cell equal to the stored own value is no change (no write, no audit, no
announcement). A scope column and a mapped locale column writing the same field and scope refuse the
row (`IMPORT_CELL_CONFLICT`), as for other fields.

## 3. Who writes — the profile opt-in

| Profile `allowSeoColumns` | `seo` present | Result |
| --- | --- | --- |
| any | no | whole file refused: `400 VALIDATION_FAILED`, `details[] = { path: 'header', issue: '<column>: SEO is switched off; remove the column' }` per SEO column |
| `false` | yes | SEO columns dropped before planning; nothing of them is written or counted; one warning `{ kind: 'seo_columns_ignored', columns, cells, profileSetting: 'allowSeoColumns' }` (`cells` = non-empty cells; `profileSetting` names the choice that would allow them, which the admin renders as *Allow SEO metadata columns*); the rest of the file applies |
| `true` | yes | cells handed to `catalog` with `importProducts(rows, { dryRun, writeSeo: true })` |

`catalog` refuses every SEO cell `not_supported` unless `writeSeo: true`; while `seo` is not
effectively present at the Command it refuses them `not_supported` too, and the row's other cells
apply. The PIM connector path (`catalogProductCommandPort.applyScopedValues`) is unchanged and
refuses SEO cells `not_supported`.

## 4. Report additions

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
row numbers. Never a refusal.

## 5. Audit and events

Each product row stays one `product.scoped_values.import` Command (`source: 'import_export'`). Its
audit entry adds, per written SEO cell, `seo:<field>@<scope>` to `before.cells` and `after.cells`
(the save's `addSeoAudit` keys: `G`, `C:<channelId>`, `CL:<channelId>/<language>`), and `seo` to
`after.changedFields`. `product.updated.v1` carries `changedFields` including `seo`; the outbox data
is the save's.

## 6. Export

While `seo` is present, after the fixed columns: the Global SEO columns (`seo:title`, …) at which any
product holds an own Global value, then the scoped SEO columns among the other scoped columns in the
existing order (field rank, field, channel code, channel language order). Cell: the own value, `NULL`
for `''`, `INHERIT` where the product holds none there. Own values at a channel the product left or a
language the channel dropped are not exported. With `seo` absent: no SEO column.

Round trip: export → import unchanged, through any profile ⇒ no write, no audit entry, no event.

## 7. Magento 2 mapping (for the documentation)

| Magento 2 | Column |
| --- | --- |
| `catalog_product_entity_varchar` `meta_title`, `store_id = 0` | `seo:title` |
| the same, `store_id = <store view>` | `seo:title@<channel>/<language>` (the store view's channel and its locale from `core_config_data` `general/locale/code`) |
| `meta_description` (`catalog_product_entity_text` or `_varchar` by version) | `seo:description…` |
| `meta_keyword` | — (not stored; search engines ignore it) |

Run the export query per store view, or use source-locale columns `seo:title[pl_PL]` and map the
locales in the profile.
