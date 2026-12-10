---
"@endora-commerce/contracts": minor
---

CSV round trip and key renames for operator translations (`specs/206-module-translation-overrides/`,
WP-9). Additive, except the CSV shapes WP-1 published, which no route served yet.

- The RFC 4180 codec `parseCsv`, `serializeCsv` and `rowsToRecords` is published from
  `@endora-commerce/contracts` (it moves out of `mod-import-export`, which now imports it).
  `parseCsv` takes an optional `{ delimiter: ',' | ';' }`; the default is unchanged.
- `TRANSLATION_CSV_COLUMNS` is now `surface, namespace, key, form, language, channel,
  placeholders, reference, current, override, status, revision`; new `TRANSLATION_CSV_IMPORT_COLUMNS`
  (the columns an import reads), `TRANSLATION_CSV_MAX_BYTES` (5 MiB), `TRANSLATION_CSV_MAX_ROWS`
  (5,000 rows with an override), `TRANSLATION_CSV_FILE_REFUSALS` (with `csv_too_many_rows` and
  `csv_encoding`), `ExportTranslationsQuerySchema`,
  `TRANSLATION_IMPORT_ROW_CODES`, `TranslationImportFindingSchema` (with the optional `column` and
  `salesChannelId`), `TranslationImportReportSchema`
  and `ImportTranslationsRefusedDetailsSchema`. `ImportTranslationsResponseSchema` now answers
  `{ dryRun, applied, rowsRead, overridesChanged, overridesUnchanged, rowsWithErrors, findings }`.
- `TranslationKeyRenamesSchema` — the shape of a module's `<bundlesDir>/renames.json`.
