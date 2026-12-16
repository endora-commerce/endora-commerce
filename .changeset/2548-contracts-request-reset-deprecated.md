---
"@endora-commerce/contracts": patch
---

`CustomerPasswordResetPort.requestReset(email, context?)` is deprecated. A reset requested by e-mail address calls `issueResetToken(email)` (counted in the throttle through `countResetRequest(email, context?)`), and a reset for an account whose id the caller already knows calls `issueResetTokenForAccount(customerAccountId)`. The method and its behaviour are unchanged until a later breaking release removes it.
