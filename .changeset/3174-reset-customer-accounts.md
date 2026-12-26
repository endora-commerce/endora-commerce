---
"@endora-commerce/mod-customer-accounts": minor
---

A password-reset link sets a password once, and works only while the account has the address it was sent to. Its token is bound to that address (new column `password_reset_tokens.recipient_proof`, a digest), a change of the address ends the open reset links of the account, and the new `passwordResetService.redeemReset` answers the address the link proved.
