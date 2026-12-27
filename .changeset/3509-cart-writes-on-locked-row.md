---
"@endora-commerce/contracts": patch
"@endora-commerce/mod-carts": patch
---

Four writes of a cart are decided on the locked cart. A cart read no longer drops the coupon of a cart an order was just placed from. When a role or a member stops needing approval, each submitted cart is withdrawn on its own, so one that cannot be written no longer keeps the others in the approver's queue. A cart is submitted only with the lines that were checked, so it cannot be submitted empty. A product added once the order has closed the cart goes into the buyer's next cart instead of being refused with `409`.
