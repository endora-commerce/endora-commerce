---
"@endora-commerce/contracts": minor
---

`approvalReturn` (`cartApprovalReturnSchema`) on the cart answers has two more causes: `cart_changed`, for a cart whose approval a change withdrew, and `prices_updated`, for an approved cart whose prices the system brought up to date. Only `coupon_dropped` carries `code` and `reason`, so read `cause` first (#3633).
