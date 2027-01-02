---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-catalog": patch
---

`InventoryStockReadPort.stockStatePredicate` takes an optional `lowStockThresholdMode` column beside the others. With it, *low* follows the stock list for products with a threshold per warehouse too; without it every product is judged by its total. New: `inventoryFiguresQuerySchema` and `lowStockReportQuerySchema`. The *Low stock* filter of the admin products list passes it.
