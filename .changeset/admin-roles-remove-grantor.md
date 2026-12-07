---
"@endora-commerce/contracts": minor
---

`AdminRolePort.remove(id, options?)` takes an optional `RemoveAdminRoleOptions` — the same `{ grantor }` shape as `UpsertAdminRoleOptions`. Given a grantor, the owner holds the deletion to the grantor's permissions and refuses a role holding a code the grantor lacks with `403 ADMIN_ROLE_GRANT_EXCEEDED`. A call without it is a platform write, unchanged. Existing callers and implementations compile as they are.
