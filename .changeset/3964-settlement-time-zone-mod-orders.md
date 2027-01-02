---
"@endora-commerce/mod-orders": minor
---

Every settlement that `/api/v1/admin/orders/stock-settlement` answers now carries `timeZone`, the default sales channel's `sales_channels.time_zone` (the default store's zone), or `Europe/Warsaw` when it cannot be read (#3964). The screen *Stock of orders sent before the upgrade* shows the preview's date, the finish and the low-stock e-mail in that zone, and names it after each time, instead of in the browser's zone. `OrderStockSettlementReadDeps` has a new required member, `shopTimeZone`.
