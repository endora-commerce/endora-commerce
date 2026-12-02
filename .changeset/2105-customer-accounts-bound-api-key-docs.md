---
'@endora-commerce/mod-customer-accounts': patch
---

**The module page says that a bound API key cannot change a profile field that has a write permission** (#2105). Once a deployment sets a `writePermission` on `customer_account.email`, `.firstName` or `.lastName`, a write that changes that field with an API key bound to an organization is refused with `403 FIELD_WRITE_FORBIDDEN`, `details[].reason` `api-key-scopes-unresolved`, as on the organization field set. The page says why, and what an operator can do instead: leave the field unguarded, or make the write from an administrator who holds the permission, or with an unbound key. Documentation only; the behaviour is unchanged.
