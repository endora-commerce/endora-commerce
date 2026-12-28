---
"@endora-commerce/mod-carts": minor
---

An approved cart goes back to its approver when the system takes its coupon off, because the coupon expired, was withdrawn or no longer reaches its minimum spend. A cart still awaiting its first decision goes back to `not_required`. Placement asks the same: `CartPlacementApplyPort.awaitsApproval` answers `true` for an approved cart whose coupon no longer counts, and the new optional `dropUnusableCoupon({ cartId })` takes the coupon off after such a refusal. A coupon that is gone when the approver approves comes off with the approval (#3610).
