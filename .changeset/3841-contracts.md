---
"@endora-commerce/contracts": minor
---

**Breaking.** `OrderReadPort` has a new required method, `sumSentQuantities(entries)`: of the reserved pieces it is given (`OrderSentQuantityEntry`: an order line, a quantity, a warehouse and the caller's `key`), how many belong to orders already sent or completed, as sums per `key` and, for entries with no `key`, per product, variant and warehouse of the line (`OrderSentQuantities`). It answers sums only, never an order id or a line id. An overlay that replaces `orderReadPort` must implement it (#3841).

Also new, for the admin stock screens: `stockLevelRowSchema.perWarehouse[]` and the variant levels of `productVariantLevelsResponseSchema` carry `reservedNotSent`, `reservedSent` and `available`; a roster row carries `cumulativeReserved`, `cumulativeReservedNotSent`, `cumulativeReservedSent` and `cumulativeAvailable`; and each variant carries `sentByWarehouse`.
