---
"@endora-commerce/mod-orders": minor
---

**Breaking.** `orderCommandPort.place` and `POST /api/v1/orders` also answer `409 ORDER_COUPON_REMOVED` when the coupon on the customer's own cart is meant for another organization or customer group, with the reason `wrong_organization` or `wrong_customer_group`. Until now the order went through without the discount. A caller, an overlay's included, reads `details.total`, and then places the order again (#3663).
