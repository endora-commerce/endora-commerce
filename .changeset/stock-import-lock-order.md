---
'@endora-commerce/mod-inventory': patch
---

A stock import no longer deadlocks with an order placement or a stock synchronisation running at the same time (#2899). Both imports now lock the stock levels they change before writing any of them, in the order the other two use.
