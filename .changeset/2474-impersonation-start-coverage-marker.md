---
---

Comments only: in `@endora-commerce/mod-admin-users`, the audit entry of an impersonation start carries a `command-coverage-ignore` comment, as the end's already does: the start is an access event recorded where it is decided, and the `admin_impersonation_reasons` row it may write holds the entry's own free text outside the audit log. No code, export or audit-log entry changes; both start routes record the same entry as before.
