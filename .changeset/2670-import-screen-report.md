---
'@endora-commerce/mod-import-export': minor
---

Issue #2670 — the import screen shows the whole import report, for every entity, not only the number of imported rows.

- **`@endora-commerce/mod-import-export`**: after a one-step import (every entity except products and URL redirects), the sentence beside the upload button says whether the file was imported, imported with warnings, imported with refused cells, had no data rows, or was rolled back. Below it the screen lists the refused rows, the refused cells (`fieldErrors`) by row, column and reason, and the warnings, each with its spreadsheet row number (the header is row 1). A warning's 0-based `index` is converted to that row number, so the same row has the same number in every list. The categories file's refused URL keys (`CATEGORY_URL_KEY_TAKEN`, `CATEGORY_SLUG_TAKEN`, `limit_reached`) and the `url_key_shadows_redirect` warning have their own sentences, in English and Polish, on the products import too. A warning kind the screen does not know is shown with its row and column where it has them, otherwise as a generic warning; a refusal code it does not know is shown as it came. The translation keys `products.warning.generic*` and `products.fieldErrors.*` are renamed `report.warning.generic*` and `report.fieldErrors.*`.
