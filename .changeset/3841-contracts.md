---
"@endora-commerce/contracts": minor
---

**Breaking.** `OrderReadPort` has a new required method, `listSentLines(productIds)`: the lines of these products, or of their variants, whose order is already sent or completed, each as an order line id, a product id and a variant id (`OrderSentLine`), in one statement. The line ids are for the caller's own reads inside the server; `inventory` answers sums only. An overlay that replaces `orderReadPort` must implement it (#3841).

Also new, for the admin stock screens: `stockLevelRowSchema.perWarehouse[]` and the variant levels of `productVariantLevelsResponseSchema` carry `reservedNotSent`, `reservedSent` and `available`; a roster row carries `cumulativeReserved`, `cumulativeReservedNotSent`, `cumulativeReservedSent` and `cumulativeAvailable`; and each variant carries `sentByWarehouse`.
