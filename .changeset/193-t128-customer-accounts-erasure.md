---
'@endora-commerce/mod-customer-accounts': minor
---

**The retention sweep's anonymisation is a declared erasure, and a deployment may put rules on the profile fields** (`specs/193-admin-form-extensions/` T128; D-300.54; constitution 4.7.0 XV).

- The `customer_account` field-set registration declares `erasures: [customer_account.anonymized]`. The scrub is still a Command Bus write with its audit entry, and its action, state and event are unchanged.
- **Behaviour change:** a deployment override on `customer_account.email`, `.firstName` or `.lastName` may now set `validation` or `writePermission`. Before, composition refused it (`override-not-accepted`). When one is set, the server enforces it on the admin member create, the profile edit and a registration a system caller starts. It is not enforced on a buyer's own storefront write (a self-registration, an invitation acceptance or a federated sign-in). No such rule refuses the anonymisation. With no override, nothing changes.
