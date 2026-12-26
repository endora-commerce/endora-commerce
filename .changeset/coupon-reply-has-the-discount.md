---
'@endora-commerce/mod-carts': patch
---

`POST` and `DELETE /api/v1/cart/coupon` answer the basket as `GET /api/v1/cart` shows it (issue #3293). The reply used to carry the code with a discount of 0 and a total without it, and no VAT. After clearing a code, the discount of an automatic promotion stays in the reply.
