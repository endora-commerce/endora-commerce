---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-import-export": minor
"@endora-commerce/mod-seo": minor
---

The SEO metadata of categories and CMS pages can be exported and imported as a CSV file in the import/export centre (`specs/216-seo-metadata-import-export/`, PR-3).

- `@endora-commerce/mod-import-export`: a new entity, `seo-meta`, offered to holders of `catalog:write` while `seo` is on. `GET /api/v1/admin/export/seo-meta.csv` writes one row per override, with a UTF-8 byte order mark. `POST /api/v1/admin/import/seo-meta?dryRun=&fileName=` takes at most 10 MiB and 50 000 rows. A row names its page by `id` or `key` and its `language`; an empty cell changes nothing, `INHERIT` removes a value and `NULL` is refused. A refused row or cell does not stop the rest. The other entities' files and reports do not change.
- `@endora-commerce/mod-import-export`: two new `degrades-without` edges on `seo`, `seoMetaOverrideReadPort` and `seoMetaOverrideCommandPort`. While `seo` is off, the entity is not offered and answers `404`.
- `@endora-commerce/contracts`: `importExportImportReportSchema` gains the optional `outcomes`, which only this entity answers, and two warning kinds, `language_not_offered` and `key_differs`. `importId` may now be `null`, for this entity only: **code that reads `ImportExportImportReport.importId` as `string | undefined` has to handle `null`.** New exports: `seoMetaImportQuerySchema` and `SeoMetaImportQuery`.
- `@endora-commerce/contracts`: `SeoMetaOverrideReadPort` gains `exportSheetRows(cursor, limit)`, every stored override of a category or CMS page. **A class that implements the port outside `@endora-commerce/mod-seo`, such as a test double, no longer compiles until it adds the method.** A caller is unaffected.
- `@endora-commerce/mod-seo`: an undo of an SEO sheet import no longer inserts an override beside one of the same page that spells its language in another case; it lists a conflict. An undo that restored nothing leaves no audit entry and can be tried again. A page saved while a file is being imported is no longer counted as unchanged.
