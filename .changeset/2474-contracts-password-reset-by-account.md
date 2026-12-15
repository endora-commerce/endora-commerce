---
"@endora-commerce/contracts": minor
---

`CustomerPasswordResetPort` (container `passwordResetService`) gains `issueResetTokenForAccount(customerAccountId)`: an operator's password-reset request for one customer account, by its id. It runs as the `customer_account.password_reset_requested` Command, which retires the account's earlier unconsumed tokens, mints a new one and writes the one audit-log entry in the same transaction, naming the actor of the current TenantContext. It is counted in the customer authentication throttle exactly as `requestReset` is, under the account's normalised e-mail address, and rejects with 429 `CUSTOMER_AUTHENTICATION_THROTTLED` past the limit. An id no live account has answers `{ rawToken: null }`. A class that implements the port itself must add the method.
