---
"@endora-commerce/mod-carts": minor
---

`GET /api/v1/organization/carts/:id` answers the coupon, the discount and the amount to pay of the cart (`discount`, `grandTotal`, `vat`), computed as on the cart of its buyer. `total` stays the net of the lines (#3634).
