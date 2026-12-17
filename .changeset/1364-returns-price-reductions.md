---
'@endora-commerce/mod-returns': minor
---

Issue #1364 — `returnRefundReadPort` implements `listPriceReductions(orderId)`: per order line, the sum of the approved amounts of the order's complaints settled with a refund or a credit, whatever state the refund is in, read in the caller's tenant scope. It is the same set and the same amounts the default refund counts against the line (the new `complaintMoney`, which `caseDefaults` now reads too), so an invoice issued afterwards and the refunds agree about the order. No behaviour of a settlement changes.
