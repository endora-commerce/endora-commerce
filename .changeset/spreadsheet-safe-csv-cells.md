---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-newsletter": patch
"@endora-commerce/mod-import-export": patch
"@endora-commerce/mod-product-feeds": patch
"@endora-commerce/mod-promotions": patch
"@endora-commerce/mod-forms": patch
"@endora-commerce/mod-price-lists": patch
"@endora-commerce/mod-dictionaries": patch
---

Every CSV writer writes its cells through one shared `csvCell(value, { separator?, numeric? })`, new in `@endora-commerce/contracts`: a cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return is prefixed with an apostrophe so a spreadsheet does not read it as a formula, then quoted per RFC 4180. A column the writer marks `numeric` keeps a plain number such as `-12.50` or `-3,00` as it is. `readCsvCell(value)` is the inverse an import applies: it drops that apostrophe. `neutraliseSpreadsheetCell` moves to the same file and is still exported from `forms-logic`. The writers: the order and return exports, the newsletter subscriber export, the import and export centre (whose products file keeps its own guard, `ImportExportAdapter.guardsOwnCells`), a product feed's run issues, a coupon batch export, the forms entry export, the price-book export and refused rows, and the dictionary orphan list. The categories, stock and price-book imports read the prefix back off.
