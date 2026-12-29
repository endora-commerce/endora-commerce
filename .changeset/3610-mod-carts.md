---
"@endora-commerce/mod-carts": minor
---

**Breaking.** `CartPlacementApplyPort` gains the required method `dropUnusableCoupon({ cartId })`. It takes a coupon that no longer counts off the cart, moves the cart's approval back one step, and answers what it took off. Where the cart has no such coupon, it answers `null` and changes nothing. An implementation or a test double of the port outside this repository no longer compiles until it has the method. One that knows no coupons answers `null`.

An approved cart goes back to its approver, who gets the approval request by e-mail again, when the system takes its coupon off, because the coupon expired, was withdrawn or no longer reaches its minimum spend. A cart still awaiting its first decision goes back to `not_required`. Placement asks the same: `CartPlacementApplyPort.awaitsApproval` answers `true` for an approved cart whose coupon no longer counts, and `dropUnusableCoupon` takes the coupon off after such a refusal. A coupon that is gone when the approver approves comes off with the approval (#3610).
