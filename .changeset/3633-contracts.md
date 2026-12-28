---
"@endora-commerce/contracts": minor
---

**Breaking.** `cartApprovalReturnSchema` (`approvalReturn` of `GET /api/v1/cart` and `GET /api/v1/organization/carts/:id`) is a union told apart by `cause`: `coupon_dropped`, with `code` and `reason`, and the new `prices_changed`, `payer_reset` and `cart_changed`, with `returnedAt` alone. Code that reads `code` or `reason` checks `cause` first. `cart_changed` comes with a cart whose `approvalStatus` is `not_required`; the others come with `pending` (#3633).
