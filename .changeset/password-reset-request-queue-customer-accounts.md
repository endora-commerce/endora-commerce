---
"@endora-commerce/mod-customer-accounts": minor
---

`passwordResetService` implements `countResetRequest`, `issueResetToken` and `recordResetRequestThrottled`. A self-service reset request is counted against the address without an account lookup, so the throttle's log line for a delay on reset requests reads `accountKnown: false` for every address: for an address an account has, it no longer carries `accountKnown: true` or the account id. The `customer_account.authentication_throttled` audit log entry for reset requests is still written, now asynchronously: the queue consumer calls `recordResetRequestThrottled`, which writes it (`stateAfter: { factor: 'password_reset', retryAfterSeconds }`) only when an account has the address. The limit itself (five requests per address per hour) is unchanged.
