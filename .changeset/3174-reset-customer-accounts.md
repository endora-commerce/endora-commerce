---
"@endora-commerce/mod-customer-accounts": minor
---

A password-reset token is bound to the address its link is sent to (new column `password_reset_tokens.recipient_proof`, a digest), and the new `passwordResetService.redeemReset` answers the address the link proved.
