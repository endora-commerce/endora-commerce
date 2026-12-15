---
"@endora-commerce/platform": minor
"@endora-commerce/mod-admin-users": patch
"@endora-commerce/mod-customer-accounts": patch
"@endora-commerce/mod-audit-logs": patch
---

An audit-log entry caused by a customer no longer records the IP address or the user agent; every entry written in a request records its `requestId`.

- `CommandBus.run` leaves `ipAddress` and `userAgent` null when the resolved actor is a customer acting for themselves, and when the actor is the system — a Command run under `withSystemScope` or `withOrgScope` — inside a request made in a customer's session. An admin user, also while impersonating a customer, and an API key keep both, and so does a system actor inside their requests or outside any request. `requestId` is recorded as before.
- `recordAuditFromContext` follows the same rule, a write with no ambient context counting as the system: for a customer-caused entry it drops an `ipAddress` the caller passes. `AuditFromContextInput` gains an optional `requestId`, which defaults to the id of the request in flight.
- `AuditPort.record` and `recordWithin` (`AuditLogService`) fill `requestId` from the request in flight when the call names none, and keep a value the call passes, `null` included. They never fill `ipAddress` or `userAgent`.
- `AttemptThrottleProfile` gains an optional `auditAddress`. The throttle's `…authentication_throttled` entry records the address the attempt came from only when it is `true`; the default is `false`. The log line keeps the address either way. The administrator profile in `@endora-commerce/mod-admin-users` sets it to `true`; the customer profile in `@endora-commerce/mod-customer-accounts` sets it to `false`, so `customer_account.authentication_throttled` records no address.
- The `@endora-commerce/mod-audit-logs` module page describes which columns an entry records.

To find the network details of a customer-caused entry, join its `requestId` to the request log. Entries recorded before the upgrade are unchanged; no migration, no setting.
