---
"@endora-commerce/contracts": patch
---

`productReviewCreateInputSchema` and `productReviewUpdateInputSchema` accept an empty `displayName`, which means "no public name". Leaving the field out of a new review still proposes the name from the account.
