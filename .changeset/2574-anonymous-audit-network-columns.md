---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/test-kit": patch
"@endora-commerce/mod-admin-users": patch
"@endora-commerce/mod-audit-logs": patch
---

An audit-log entry written while handling a request that identifies nobody — no session and no API key — no longer records the IP address or the user agent, unless its object type is one a composed module declares to keep them.

- `CommandBus.run` leaves `ipAddress` and `userAgent` null on an entry with no actor written in such a request, or outside any request, unless the entry's `objectType` is in the composed manifests' `keepNetworkDetailsObjectTypes`. The anonymous storefront flows are covered: `organization.register` and the entries written with it, `organization.email_verified` with the `customer_account.email_verified` it runs, and the other public ones. A request made with a session or an API key, an unbound one included, behaves as before. `requestId` is recorded as before.
- `recordAuditFromContext` follows the same rule and reads no manifest, so in such a request it leaves both null for every object type, an `ipAddress` the caller passes included.
- `ModuleManifest` (`@endora-commerce/contracts`) gains an optional `keepNetworkDetailsObjectTypes`, a list of audit object types. `@endora-commerce/mod-admin-users` lists `admin_user`. List only the object type of a platform-global principal, never a customer account, an Organization or a tenant's record.
- `composeTestServer` (`@endora-commerce/test-kit`) composes its Command Bus with the list, as `composeApp` does.
- The `@endora-commerce/mod-audit-logs` module page describes the rule.

Entries recorded before the upgrade are unchanged; no migration, no setting. To find the address of such an entry, join its `requestId` to the request log.
