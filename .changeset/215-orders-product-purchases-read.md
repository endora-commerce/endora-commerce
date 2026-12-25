---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-orders': minor
---

**Breaking.** `OrderReadPort` gains the required method `listPurchasesOfProductForCustomer(customer, productId, options)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

`OrderReadPort` gains `listPurchasesOfProductForCustomer(customer, productId, { placedAtOrBefore, limit, includeRefunded?, orderId? })`, answering `OrderProductPurchase[]` (new type: `orderId`, `placedAt`, `refunded`, `lines: { orderItemId, quantity }[]`). It returns the orders the customer may read under the same rule as `findByIdForCustomer` that hold a line of the product (itself or a variant), are not cancelled, have payment status `paid` or `deferred`, and were placed no later than `placedAtOrBefore`; newest first, at most `limit`, which must be an integer from 1 to 20 (anything else throws a `RangeError`). With `includeRefunded` it also answers orders refunded as a whole, marked `refunded: true`; with `orderId` it answers about that one order by the same terms. Under an ambient scope that is not the customer's own (a system or admin scope) the read is kept to the customer's Organization.

