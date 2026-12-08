---
"@endora-commerce/mod-customer-accounts": minor
---

A customer account's withdrawal is announced once its write has committed: a block that blocked the account announces `customer_account.blocked.v1`, after the account's sessions have ended, and a soft delete or a member's removal from its organization announces `customer_account.deleted.v1`. A block that changes nothing, an unblock, a restore and a write that does not commit announce nothing.
