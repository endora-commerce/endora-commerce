---
"@endora-commerce/mod-customer-accounts": minor
---

`passwordResetService` implements `countResetRequest` and `issueResetToken`. A self-service reset request is counted against the address without an account lookup, so when repeated requests start a delay the throttle logs the line with `accountKnown: false` and writes no `customer_account.authentication_throttled` audit log entry for that factor; the limit itself (five requests per address per hour) is unchanged.
