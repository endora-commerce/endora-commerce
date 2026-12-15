---
"@endora-commerce/mod-customer-accounts": patch
---

`passwordResetService` implements `issueResetTokenForAccount(customerAccountId)` as the new `customer_account.password_reset_requested` Command: the reset token and its audit-log entry commit together, and the entry's actor and request details come from the request. The request is counted in the account's password-reset throttle as a request by e-mail address is, so it shares that budget with the account holder's own requests. `PasswordResetService` takes the Command Bus as an optional sixth constructor argument.
