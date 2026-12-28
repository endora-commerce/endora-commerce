---
"@endora-commerce/mod-orders": minor
---

**Breaking.** `orderCommandPort.place` and `POST /api/v1/orders` refuse an order from the customer's own cart when the cart's coupon no longer counts, with `409 ORDER_COUPON_REMOVED`. Until now the order went through at the higher price without a word. The coupon is off the cart by then. `details` carries `couponCode`, `reason`, `total`, `currency` and `cartId`. A caller, an overlay's included, reads the new total, and then places the order again: it goes through at that total.

The same answer replaces `409 PROMOTION_USAGE_LIMIT_REACHED` when another order takes the last use of the cart's coupon. An approved cart answers `409 ORDER_CART_APPROVAL_REQUIRED` as before (#3638).
