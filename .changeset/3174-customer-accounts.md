---
"@endora-commerce/mod-customer-accounts": minor
---

`markEmailVerifiedCommand` takes an optional `expectedEmail`, compared under the lock on the account; an account with another address by then is refused with `400 TOKEN_INVALID_OR_EXPIRED`.
