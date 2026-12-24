---
"@endora-commerce/contracts": minor
---

- `OrderReadPort.listItemsForOrders(orderIds)` answers the lines of many orders in one read. A
  hand-written implementation of the port, a test double for example, has to add it.
- The quote request detail, list row and PDF data gain an optional `taxRateStatus`: `single` (as
  before; an absent status reads as this), `mixed` (`taxRate` is `0` and each line carries its own) or
  `unknown` (every rate is `0` and none is one: show net amounts and no VAT). The schema is
  `quoteTaxRateStatusSchema`. A client that computes gross amounts from `taxRate` reads it first.
- A line of the quote PDF data gains an optional `taxRate`.
