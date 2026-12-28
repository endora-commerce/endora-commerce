---
"@endora-commerce/contracts": minor
---

`GET /api/v1/cart` and `GET /api/v1/organization/carts/:id` answer `approvalReturn` (`cartApprovalReturnSchema`): the coupon, the reason and the time, while a cart awaits approval again because its coupon stopped applying. `null` otherwise, and for a reply without the key (#3610).
