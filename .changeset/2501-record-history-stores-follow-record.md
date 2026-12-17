---
"@endora-commerce/mod-carts": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-orders": patch
---

A record's history now carries its record's tenancy classification instead of none:
`CartAuditEntry` is `@TransitivelyScoped('Cart', 'cartId')`, `QuoteRequestEvent` and
`QuoteRequestRevision` are `@TransitivelyScoped('QuoteRequest', 'quoteRequestId')`, and
`OrderComment` is `@TransitivelyScoped('Order', 'orderId')`. They were `@GlobalEntity`. The
classification attaches no query filter, so no table, column or reply changes: every history is
still read only after its cart, quote request or order has been loaded through the module's
scoped read, and only by that record's id.
