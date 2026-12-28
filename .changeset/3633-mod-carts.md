---
"@endora-commerce/mod-carts": minor
---

**Breaking.** An approved cart that its buyer changes, or whose payer can no longer be used, goes to `not_required`, no longer to `pending`. The buyer sees that the approval was withdrawn and sends the cart again when it is ready; the approver gets the request by e-mail then, and no longer finds a cart in the pending list that nobody sent. An integration that waited for `pending` after such a change reads `not_required` with `primaryCta: "submit_for_approval"` and `approvalReturn.cause: "cart_changed"`.

An approved cart whose prices the system brings up to date still goes to `pending`, and its approvers now get the request by e-mail at once, one for each change. The history names `system` and the cause. A change that leaves the cart as it was (the same coupon, the same payer, current prices) no longer withdraws an approval. Carts that wait for approval on the day of the upgrade stay as they are (#3633).
