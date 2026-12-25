---
"@endora-commerce/contracts": minor
---

**Breaking.** `OrderReadPort` gains the required method `listItemsForOrders(orderIds)`, which answers the
lines of many orders in one read (ruling D-307). A caller of the port needs no change. An implementation
or a test double of `orderReadPort` outside this repository no longer compiles until it has the method:
`listItemsForOrders: async (orderIds) => ` the lines whose `orderId` is one of `orderIds`, and an empty
array for an empty input.

- The quote request detail, list row and PDF data gain an optional `taxRateStatus`: `single` (as
  before; an absent status reads as this), `mixed` (`taxRate` is `0` and each line carries its own) or
  `unknown` (every rate is `0` and none is one: show net amounts and no VAT). The schema is
  `quoteTaxRateStatusSchema`. A client that computes gross amounts from `taxRate` reads it first.
- A line of the quote PDF data gains an optional `taxRate`.
