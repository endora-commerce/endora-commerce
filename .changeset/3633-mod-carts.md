---
"@endora-commerce/mod-carts": minor
---

**Breaking.** A buyer who changes an approved cart (a line, a quantity, the coupon, the payer, the lines a reorder or a quote puts in it) withdraws its approval: `approvalStatus` goes from `approved` to `not_required`, where it went to `pending`. The buyer sends the cart again, and the approvers get their e-mail then. Code that waits for `pending` after such a change waits for the new submission instead; `approvalReturn.cause` is `cart_changed` until then.

A price the system brings up to date on an approved cart still makes it `pending`, and the approvers now get the approval request by e-mail, once for all the lines. Its history row names `system` as the actor. Carts that are `pending` when the release is installed stay `pending` (#3633).
