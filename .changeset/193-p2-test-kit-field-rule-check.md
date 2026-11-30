---
'@endora-commerce/test-kit': minor
---

**`sealedFormRegistry` answers the field-rule check** (`specs/193-admin-form-extensions/` WP-P2). Additive only.

- The sealed registry now also exposes `fieldRuleCheck(action)`, the check the Command Bus runs first for an action. A module's own test can hold its writers to a deployment's tightened rules without naming the host's `@endora-commerce/platform/composition`, which `check:platform-surface` refuses as `host-internal-subpath`.
- The input takes two new optional keys. `permissionCodes` lists the codes a `writePermission` override may name. `permissionChecker` is the checker it is held against. Absent, there are no codes and the platform's default checker applies, as before.
