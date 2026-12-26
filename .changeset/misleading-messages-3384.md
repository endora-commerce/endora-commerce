---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-quick-order': minor
---

Issue #3384: the quick-order import reads a semicolon- or tab-separated file, and says when a file has no header row.

- A file's cells may be separated by commas, semicolons or tabs. The import uses the separator with which the header row names both `sku` and `quantity`, so a spreadsheet saved as CSV with semicolons is no longer refused row by row. A comma-separated file reads as before.
- `QuickOrderImportSummary` gains an optional `missingHeader`, `true` when the file has no usable `sku,quantity` header row. Its rows, if any, are still each rejected as `malformed_row`. A one-line paste, which was read as a header with nothing under it and answered with an empty preview, now answers `missingHeader: true`. The operator's import preview asks for the header row in place of "No rows matched the catalog".
