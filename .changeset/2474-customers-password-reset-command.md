---
"@endora-commerce/mod-customers": patch
---

`POST /api/v1/admin/customers/:id/password-reset` asks `customer_accounts` for the token by the account's id (`passwordResetService.issueResetTokenForAccount`) instead of by its e-mail address, and no longer writes its audit-log entry by hand: the `customer_account.password_reset_requested` Command records it, in the token's transaction, so the entry now carries the request id, address and user agent as other Command entries do. The action name, the object, the actor and the empty state are unchanged, and the request still counts against the customer's password-reset throttle, answering 429 `CUSTOMER_AUTHENTICATION_THROTTLED` past it. `CustomersAdminDeps` no longer takes `auditLogService`. The address-book retirement job's audit entries are unchanged.
