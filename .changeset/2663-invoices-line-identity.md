---
'@endora-commerce/mod-invoices': patch
---

Issue #2663 — the invoice detail (`buildDetail`, `GET /api/v1/admin/invoices/:id`) publishes each line's stored `orderItemId` and `lineKind` for invoices, proformas and corrective invoices, `null` where the line records none. A price reduction can now be matched to the goods line it reduces through `orderItemId`. No migration; no amount changes.
