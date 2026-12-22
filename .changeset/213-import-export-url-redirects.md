---
'@endora-commerce/mod-import-export': minor
---

The import/export centre offers URL redirects while `url_redirects` is present, as the `url-redirects` entity: export with `url_redirects:read`, import with `url_redirects:write`. With the module off the entity is not listed and its slug answers `404`, as an unknown one does.

- The export takes the rule list's filters (`channelId`, `languageCode`, `origin`, `enabled`) and reports in `X-Export-Omitted-Not-Visible` how many rules it left out because the administrator may not see their target. A note beginning with `=`, `+`, `-` or `@` is written so a spreadsheet shows it as text, and the import reads every cell back, so an exported file re-imports unchanged.
- `POST /api/v1/admin/import/url-redirects` takes `dryRun`, `flattenChains` and `fileName`, and accepts files of up to 20 MiB. A refused row does not stop the run: the report carries `summary` (created, updated, unchanged, deleted, skipped, refused), `rows` (each listed row's outcome, code, details and sentence by its spreadsheet row number, and each warning's code and sentence in `warningMessages`), `rowsTruncated` and, for an applied file, `importId`; `errors` stays empty. The sentences are in the language the request is answered in, the one the error envelope resolves; the codes are the same in every language.
- The centre's screen checks a URL redirects file first and shows that report before "Apply", with the choice to point chains at their final page. It shows each row's sentence with its code beside it, and labels only the outcomes, the counts and the column refusal itself.
- Entity slugs may contain a hyphen. `ImportExportService.exportFile(entity, query)` answers the file and the omitted count; `exportToCsv` is unchanged.
