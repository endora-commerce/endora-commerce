---
'@endora-commerce/contracts': minor
---

`stockImportErrorSchema.reason` has a new value, `stock_kept_per_variant`: the warehouse stock file refuses a row for a product that counts stock per variant (#3792). A consumer that handles every reason has to handle this one. `StockLevelImportRow`'s description now says which rows `importStockLevels` refuses, and with which `code`.
