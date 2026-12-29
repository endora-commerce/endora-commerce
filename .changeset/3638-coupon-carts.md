---
"@endora-commerce/mod-carts": minor
---

**Breaking.** `CartPlacementApplyPort` gains the required method `unusableCoupon(em, { cartId })`. It answers the cart's coupon and the reason when the coupon no longer counts, and `null` otherwise. An implementation or a test double of the port outside this repository no longer compiles until it has the method. One that knows no coupons answers `null`. `dropUnusableCoupon` answers the coupon's `code` and `reason` beside the approval status.

The cart takes off a coupon that is used up or that its sales channel no longer offers, and says so in `couponDroppedThisRead`. `POST /api/v1/cart/coupon` refuses such a coupon with `422 CART_COUPON_REJECTED` and the reason `usage_limit_reached` or `wrong_channel` (#3638).
