---
"@endora-commerce/mod-carts": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-returns": patch
---

A record's child rows now carry their record's tenancy classification instead of none: `CartItem`
is `@TransitivelyScoped('Cart', 'cartId')`, `QuoteRequestItem` is
`@TransitivelyScoped('QuoteRequest', 'quoteRequestId')`, `OrderItem` and `OrderAppliedPromotion`
are `@TransitivelyScoped('Order', 'orderId')`, and `ReturnCaseComment`, `ReturnCaseItem`,
`Refund` and `ReturnShipment` are `@TransitivelyScoped('ReturnCase', 'returnCaseId')`. They were
`@GlobalEntity`. The classification attaches no query filter, so no table, column or reply
changes: the rows are still read only after their cart, quote request, order or return case has
been loaded through the module's scoped read, and only by that record's id. A guest return case's
rows follow the case's empty organization.
