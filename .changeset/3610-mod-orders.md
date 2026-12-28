---
"@endora-commerce/mod-orders": minor
---

An order from an approved cart whose coupon no longer counts is refused with `409 ORDER_CART_APPROVAL_REQUIRED` and the new `details.code` `cart_approval_coupon_dropped`, and the cart goes back to its approver (#3610).
