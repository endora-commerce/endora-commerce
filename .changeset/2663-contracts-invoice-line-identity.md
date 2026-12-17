---
'@endora-commerce/contracts': minor
---

Issue #2663 — `invoiceLineSchema` gains two optional, nullable fields: `orderItemId` (uuid, the order line the invoice line was issued from) and `lineKind`, typed by the new `invoiceLineKindSchema` / `InvoiceLineKind` (`goods`, `delivery`, `payment_surcharge`, `discount`, `price_reduction`, `retained`). A `price_reduction` line names, through `orderItemId`, the goods line it reduces, so a consumer of `InvoiceDetail` such as an e-invoice serializer or an ERP export no longer has to match it by name. Additive: existing consumers and producers are unaffected.
