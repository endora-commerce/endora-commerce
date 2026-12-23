---
"@endora-commerce/mod-import-export": minor
---

The admin screens for SEO metadata in the products file (`specs/216-seo-metadata-import-export/`, PR-4a). Products only: no other entity gains SEO columns or controls.

- `@endora-commerce/mod-import-export`: the import profile dialog has an **Allow SEO metadata columns** checkbox with help text, saved as `allowSeoColumns`. It is off for a new profile. The profiles list shows an **SEO** badge on profiles that allow SEO columns. While `seo` is off, neither the checkbox nor the badge is shown, and saving a profile leaves out `allowSeoColumns`, so the stored setting is kept.
- `@endora-commerce/mod-import-export`: the products export on the Import / Export screen offers **Columns to export**: **Catalog only** (preselected, sends no `columns`, the file as before), **Catalog and SEO** (`columns=all`) and **SEO only** (`columns=seo`). A `422 IMPORT_EXPORT_TOO_MANY_COLUMNS` is shown as a sentence with buttons for the partial exports, instead of being downloaded as a file. While `seo` is off there is no choice, and the export link is the catalog file, as before.
- `@endora-commerce/mod-import-export`: while `seo` is off, the products import report words `seo_columns_ignored` without pointing at the profile setting, which the dialog does not show then.
