---
'@endora-commerce/contracts': minor
---

Issue #1364 — `ReturnRefundReadPort` gains `listPriceReductions(orderId): Promise<OrderPriceReduction[]>`, and the new `OrderPriceReduction` type (`{ orderItemId, gross }`, `gross` a two-place decimal string above 0). Per order line it answers the approved amounts of the order's complaints settled with a refund or a credit, whether or not the money has been paid out yet: the set the default refund counts against the line. A complaint carries no discount. `@endora-commerce/mod-invoices` reads it for a proforma; a VAT invoice does not show the reduction (issue #2754).

Additive for consumers. The port interface gains a required member, so an implementation outside this repository has to add it; `@endora-commerce/mod-returns` implements it.
