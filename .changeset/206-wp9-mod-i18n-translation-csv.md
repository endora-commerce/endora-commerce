---
"@endora-commerce/mod-i18n": minor
---

CSV export and import of translation overrides, and declared key renames
(`specs/206-module-translation-overrides/`, WP-9).

- `GET /api/v1/admin/i18n/translations/export.csv` (`translations:read`) downloads the
  translations list as filtered, one row per key, plural form, language and scope, with the English
  default, placeholders, current text, override, status and revision; UTF-8 with a byte order mark.
  Cells that a spreadsheet would read as a formula are exported as text with a leading apostrophe,
  which the import removes again.
- `POST /api/v1/admin/i18n/translations/import?dryRun=true|false` (`translations:write`) reads a
  file of that shape (`text/csv` or a JSON string, at most 5 MB, with or without a byte order mark),
  validates each override as the editor does and reports every finding by row, with the column to
  correct and the scope. A file that is not UTF-8 is refused (`csv_encoding`); a file with more than
  5,000 rows with an override is refused with 413 (`csv_too_many_rows`); columns may be separated by
  commas or semicolons. A dry run writes
  nothing; a real run with any error answers 422 `TRANSLATION_OVERRIDE_INVALID` and writes nothing;
  a clean one writes every change in one transaction as `i18n.translation_override.imported`
  audit entries sharing an `importId`, written set-based with the override revision moved once per
  import. A row's `revision` must match the stored override, as the editor's save does. Rows with an
  empty or blank override are skipped. Storefront texts export and import too, now that the
  storefront surface is served; a storefront import posts the storefront's cache tags.
- A module may ship `<bundlesDir>/renames.json` (`{ "old.key": "new.key" }`); on boot,
  `i18n:reload` and `module:install`, overrides of an old key move to the new key as
  `i18n.translation_override.renamed`, run by the system. A target that is missing or already
  overridden leaves the override in place, listed `orphaned`.
- Settings → Translations gains **Export CSV** and **Import CSV**; the import checks the file first
  and shows the counts and every problem before anything is written. New `core` bundle keys
  `translations.csv.*` and `translations.import.*` (English and Polish).
