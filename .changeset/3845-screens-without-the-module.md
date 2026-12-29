---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-customers": patch
"@endora-commerce/mod-orders": patch
---

An admin screen no longer offers what a switched-off module serves. The product editor has no *Inventory* tab without Inventory; the order rules and the packaging units are then at the end of *Details*. The order page has no *Delivery* tab without Shipments, no *Clone to quote* without Quote Requests and no invoice action without Invoices. The customer page has no quote requests on *Activity* without Quote Requests and no *Reset two-step verification* without two-step verification (#3845).
