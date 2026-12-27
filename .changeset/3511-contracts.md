---
"@endora-commerce/contracts": minor
---

`SubscriberDetail` has `verifiedBy`: the account that has verified the subscriber's address while the subscriber is still to be given to it, `null` when there is none (#3511). Its `customerAccountId` is `null` for a reader who does not reach that account.
