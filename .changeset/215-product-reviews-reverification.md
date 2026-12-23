---
"@endora-commerce/mod-product-reviews": minor
---

`product_reviews` keeps the *Verified purchase* marker in step with the order behind it (the module is still **off** by default):

- When an order is cancelled, paid, refunded or its payment fails, or a return or complaint is settled, the module's worker checks the reviews that order concerns, usually within a minute. The marker is removed, moved to another qualifying order of the customer, granted, or, after a settled complaint, restored for the order that had earned it. The review's status never changes.
- The daily maintenance checks the same for events that were missed: up to 5,000 marked reviews not checked for 30 days and up to 5,000 unmarked ones written in the last 90 days.
- While `returns` is absent a check grants nothing and removes the marker only for a cancelled or unpaid order, or an account that is deleted or blocked.
- Each change is one audited Command, `product_review.reverify`, and emits `product_review.verification_changed.v1`. Nothing about the order appears in the event, the audit entry, a log or a storefront answer.
- A migration lets a storefront review without the marker keep the id of the order that had earned it. The id is never shown; an edit replaces it and the erasure of the account clears it.
- The erasure of an account now takes the lock its author's writes take, so a check running at the same time cannot leave an order's id behind.
