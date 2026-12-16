---
"@endora-commerce/platform": patch
---

A `tenant.escape_hatch` audit-log row — the record of a `withSystemScope(...)`, `withOrgScope(...)` or `enterSystemScope(...)` widening, with the object type `organization` or `tenant_scope` — records the IP address and the user agent by the rule the Command Bus and `recordAuditFromContext` follow.

- A widening made for a request that identifies nobody (no session and no API key), or for a request made in a customer's session, leaves `ipAddress` and `userAgent` null. `requestId` is recorded as before.
- A widening made for an administrator's request, also while impersonating a customer, or for an API key's request, keeps both, as before.
- The row reads no manifest's `keepNetworkDetailsObjectTypes`, as `recordAuditFromContext` does not: that list names object types of a platform-global principal, and an `organization` or `tenant_scope` row is never one.

Rows recorded before the upgrade are unchanged; no migration, no setting. To find the address of such a row, join its `requestId` to the request log.
