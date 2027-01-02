---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-promotions": minor
"@endora-commerce/mod-carts": minor
---

Each entry of a cart's `appliedPromotions` says the `code` it applied by, `null` for a promotion without one. The checkout no longer shows such a promotion as a coupon with a *Remove* button that does nothing: the cart page and the checkout show the promotions without a code on one line, *Promotion*, and a coupon beside them with its own discount (#4015).

`GET /api/v1/organization/carts/:id` answers `appliedPromotions` too, as the buyer's cart does, and the page on which an organization approves a cart shows the coupon and the promotions apart.
