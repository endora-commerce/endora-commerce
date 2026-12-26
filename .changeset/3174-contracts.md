---
"@endora-commerce/contracts": minor
---

New port `customerEmailVerificationPort` (`CustomerEmailVerificationPort`, `CustomerEmailVerificationRequest`), served by `organizations`: `request({ customerAccountId, salesChannelId, language })` queues the e-mail that asks a customer to verify their address. `CustomerAccountMemberCommandPort.markEmailVerifiedCommand` takes an optional `expectedEmail`; an account with another address by then is refused with `400 TOKEN_INVALID_OR_EXPIRED`.
