---
"@endora-commerce/mod-crm": patch
---

The opportunity audit-state tests use `expectNoAuditValues` from `@endora-commerce/test-kit/audit` instead of a local copy. No runtime change.
