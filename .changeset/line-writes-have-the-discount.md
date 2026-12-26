---
'@endora-commerce/mod-carts': minor
---

Changing and removing a basket line (`PATCH` and `DELETE /api/v1/cart/items/:itemId`) answer the basket as `GET /api/v1/cart` shows it: the discount, the applied promotions, the total and the VAT, each line at the price placement charges, with its name and its minimum flags (issue #3293). The reply used to carry a discount of 0 beside an applied code, no VAT and the stored prices. Adding a line (`POST /api/v1/cart/items`) keeps that short reply; read the basket for its discount.

A coupon that no longer applies after the change is dropped, as before, by the next `GET /api/v1/cart`, which says so in `couponDroppedThisRead`. The replies of the writes, those to the coupon included, leave that notice and the one in `buyingForReset` to it. Until then such a code is in the reply with no discount.
