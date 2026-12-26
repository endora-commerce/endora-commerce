---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-credit-limits': minor
---

**Breaking.** `PaidOrderReadPort` gains a required `numbersByIds`: an overlay that implements the port adds it. A payer's credit-limit table shows an order a related buyer placed on that limit by its number, and names the buyer.

- `PaidOrderReadPort` gains `numbersByIds(payerOrganizationId, orderIds)`, which returns the number and the buyer of each asked order that names the payer. An implementation of the port adds this method.
- `GET /api/v1/me/credit-limit` answers such an order's `orderBusinessId`, which was `null` before, and a new `placedByOrganizationName` on each listed reservation (`null` for the Organization's own orders). Only a member whose role holds `orders.view_organization` sees these rows.
- The storefront opens such an order under *Orders we pay for* for a member who may read those. Anyone else sees its number without a link.
