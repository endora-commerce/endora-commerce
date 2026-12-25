---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-seo": minor
"@endora-commerce/mod-cms": minor
---

**Breaking.** `CmsPageReadPort` gains the required method `listBySlugs(slugs)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

The SEO metadata sheet of categories and CMS pages, inside `seo` (`specs/216-seo-metadata-import-export/`, PR-3).

- `@endora-commerce/contracts`: a new port, `seoMetaOverrideCommandPort` (`SeoMetaOverrideCommandPort.importOverrides(rows, { dryRun, fileName?, source? })`). It writes the title, description and Open Graph overrides of categories and CMS pages in one audited Command, `seo_meta_override.import`, or with `dryRun` answers the same report without a write. A row names its page by id or key and its language; its cells are `set` or `inherit`, keyed by a column of `SEO_META_SHEET_VALUE_COLUMNS`. A refused row or cell is in the report (`SeoMetaImportReport`, rows counted from 0) and the rest applies. More than `SEO_META_SHEET_ROWS_MAX` (50 000) rows is `400 VALIDATION_FAILED`.
- `@endora-commerce/contracts`: `CmsPageReadPort` gains `listBySlugs(slugs)`, every existing page whose own slug is one of these.
- `@endora-commerce/mod-seo`: `GET /api/v1/admin/seo/meta-imports` lists the 20 most recent imports, with who imported and the counts. `POST /api/v1/admin/seo/meta-imports/:id/revert` undoes one: every override goes back to its whole state before the import, except one changed since, which stays and is listed. An import already undone, or no longer among the 20 most recent, answers `409 SEO_META_IMPORT_NOT_REVERTIBLE`. Both routes need `catalog:write`.
- `@endora-commerce/mod-seo`: an import and its undo emit `SEO_META_CHANGED_EVENT` for the pages they changed, as the SEO editor's save does, so the storefront drops its copies.
- `@endora-commerce/mod-seo`: a migration adds two tables, `seo_meta_imports` and `seo_meta_import_items`. No existing table changes.
- `@endora-commerce/mod-seo`: a new `degrades-without` edge on `admin_users`. While it is off, the list of imports shows no administrator name.
