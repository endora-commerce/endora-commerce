---
---

Comments only: in `@endora-commerce/mod-customer-accounts`, `@endora-commerce/mod-admin-users` and `@endora-commerce/mod-api-keys`, the audit entries of a throttled password-reset request, the end of an impersonation, and an API key's out-of-scope and not-bound refusals carry a `command-coverage-ignore` comment: each is a refusal or access event with no data change, recorded where it is decided. No code, export or audit-log entry changes.
