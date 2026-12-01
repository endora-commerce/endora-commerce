---
'@endora-commerce/test-kit': minor
---

**`sealedFormRegistry` answers field-rule checks and takes permissions** (`specs/193-admin-form-extensions/` WP-P2). Additive only.

- The sealed registry exposes `fieldRuleCheck(action)`, the check the bus runs first in a writer's transaction, so a module's own test can hold its writers to a deployment's tightened rules without naming the host's `./composition`.
- `permissionCodes` lists the codes a `writePermission` override may name, and `permissionChecker` answers a guarded write; without it a guarded write fails closed, as in a root with none.
