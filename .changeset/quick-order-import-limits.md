---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-quick-order": patch
---

The quick-order file import refuses a file before parsing it: an upload over `QUICK_ORDER_IMPORT_MAX_FILE_BYTES` (5 MiB, CSV or .xlsx), a workbook whose parts unpack to more than `QUICK_ORDER_IMPORT_MAX_EXPANDED_BYTES` (50 MiB, measured, not the sizes the archive states), or a sheet with more than the 10 000-row import ceiling below its header. Each is `413 QUICK_ORDER_IMPORT_TOO_LARGE` (new in `ERROR_CODES`, declared by `quick_order`), `details.code` `file_bytes`, `expanded_bytes` or `rows`, worded in English and Polish. A workbook row is read up to `QUICK_ORDER_IMPORT_MAX_COLUMNS` (256) columns. No new dependency: the workbook is measured with `node:zlib` before `exceljs` reads it.
