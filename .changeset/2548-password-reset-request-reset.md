---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-customer-accounts": minor
---

**Breaking.** `CustomerPasswordResetPort.requestReset` (`passwordResetService`), deprecated since 0.116.0, is removed (ruling D-307). A request by e-mail address calls `countResetRequest(email, context?)` and then `issueResetToken(email)`; an operator's request for one account calls `issueResetTokenForAccount(customerAccountId)`. `issueResetToken` alone is not counted in the limit of reset requests per address, so call `countResetRequest` first and issue nothing when it rejects with 429 `CUSTOMER_AUTHENTICATION_THROTTLED`.
