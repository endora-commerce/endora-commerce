---
"@endora-commerce/mod-import-export": minor
---

The admin screens for SEO metadata in the products file (`specs/216-seo-metadata-import-export/`, PR-4a). Products only: no other entity gains SEO columns or controls.

- `@endora-commerce/mod-import-export`: the import profile dialog has an **Allow SEO metadata columns** checkbox with help text, saved as `allowSeoColumns`. It is off for a new profile. The profiles list shows an **SEO** badge on profiles that allow SEO columns. While `seo` is off, neither the checkbox nor the badge is shown, and saving a profile leaves out `allowSeoColumns`, so the stored setting is kept.
- `@endora-commerce/mod-import-export`: the products export on the Import / Export screen offers **Columns to export**: **Catalog only** (preselected, sends no `columns`, the file as before), **Catalog and SEO** (`columns=all`) and **SEO only** (`columns=seo`). The two files with SEO columns are read through the admin kit's `getBlob`, so an expired session sends the operator to sign in, and they are named `products-catalog-seo-<date>.csv` and `products-seo-<date>.csv` with the local date. A `422 IMPORT_EXPORT_TOO_MANY_COLUMNS` is shown as a sentence with buttons for the partial exports, instead of being downloaded as a file, with the column count in the language's plural form. While `seo` is off there is no choice, and the export link is the catalog file, as before.
- `@endora-commerce/mod-import-export`: the refusal of a file with SEO columns through a profile that allows them while `seo` is off now advises removing the SEO columns from the file or switching the SEO module on. The Polish `errors.IMPORT_EXPORT_TOO_MANY_COLUMNS` sentence no longer puts the column count before a noun form that fits only some numbers.
- `@endora-commerce/mod-import-export`: while `seo` is off, the products import report words `seo_columns_ignored` without pointing at the profile setting, which the dialog does not show then.
