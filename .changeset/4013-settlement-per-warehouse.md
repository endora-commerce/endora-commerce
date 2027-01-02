---
"@endora-commerce/mod-inventory": minor
"@endora-commerce/mod-orders": patch
---

`SentStockSettlementChange` takes an optional `warehouses`, the pieces taken off per warehouse, and `ConsumedStockChange` an optional `warehousesBefore`. The settlement of sent orders passes the first, so its low-stock message covers products with a threshold per warehouse.
