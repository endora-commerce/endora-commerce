---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-seo": minor
"@endora-commerce/mod-catalog": minor
"@endora-commerce/mod-search": minor
---

**BREAKING:** `SeoProductMetaWritePort` gains a required method, `checkCells(input: { cells: readonly SeoProductCellCheck[] }): Promise<SeoCellCheckAnswer[]>`. A caller of the port is unaffected. A class that implements the port outside `@endora-commerce/mod-seo`, such as an overlay's or a test double, no longer compiles until it adds the method. An implementation with no checks to make answers `{ ok: true, op: cell.op }` for each cell, in order. Ruled under D-307.

The seams for SEO columns in the products file (`specs/216-seo-metadata-import-export/`, PR-1 step A). Products only. No import or export adapter turns them on yet, so an import or an export behaves exactly as before.

- `@endora-commerce/contracts`: `SEO_PRODUCT_FILE_COLUMNS` lists the products file's SEO value columns as `SeoFileColumn` rows (`field`, `column`, `position`, `displayLength`, `nullCell`): `seo:title`, `seo:description`, `seo:ogTitle`, `seo:ogDescription`, `seo:ogImageUrl`. `SEO_TITLE_DISPLAY_LENGTH` (60) and `SEO_DESCRIPTION_DISPLAY_LENGTH` (160) are the lengths a title and a description are displayed at. `SeoColumnFamily` is the open `seo:${string}` family. `SeoProductCellCheck` and `SeoCellCheckAnswer` are the input and the answer of `checkCells`.
- `@endora-commerce/contracts`: `ProductImportCell.field` accepts `FieldPath | SeoColumnFamily`. It only widens what a caller may pass. `FieldPath` is unchanged. An implementation of `CatalogBulkImportPort.importProducts` that switches exhaustively on `cell.field` needs a branch for the other `seo:` names.
- `@endora-commerce/mod-seo`: `checkCells` answers a refusal code for each cell before anything is written, with the same codes a product save refuses with (`too_long`, `unsafe_url`, `inherit_at_global`, `invalid`) and `not_supported` for a field it does not know. It looks up whether each page exists once per page type per call. No code a product save already returns changes.
- `@endora-commerce/mod-catalog`: the composed products import service takes `importProducts(rows, { dryRun, writeSeo })`. With `writeSeo` set and `seo` present, a row's SEO cells are checked once per call and written in the row's own `product.scoped_values.import` Command, beside its other cells and in the same audit entry (`seo:<field>@<scope>` before and after). A refused cell becomes a field error for that cell, and the rest of the row applies. A cell equal to what is stored writes nothing. Without `writeSeo`, or with `seo` off, every SEO cell is still refused `not_supported`. `CatalogBulkImportPort` itself is unchanged.
- `@endora-commerce/mod-catalog`: `product.updated.v1`, the product Commands' audit `changedFields` and their hook data now also list `seo:<field>` for each SEO field written, beside `seo` (for example `['name', 'seo', 'seo:title']`). This applies to the editor's save and to the products import. A reader that looks for `seo` keeps working. A reader that compares the whole list exactly sees the extra entries.
- `@endora-commerce/mod-catalog`: the `seoProductMetaWritePort` absence sentence in the manifest now covers the products import.
- `@endora-commerce/mod-search`: a `product.updated.v1` whose every changed field is `seo` or `seo:<field>` no longer re-indexes the product, because search indexes no SEO field. An event without `changedFields`, or naming any other field, re-indexes as before.
