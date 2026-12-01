---
'@endora-commerce/test-kit': minor
---

**`composeTestServer` judges and enforces admin-read `readPermission` as `composeApp` does** (issue #2078).

- The entity-extension loader registry is built with `permissions: entityExtensionPermissionsFrom(manifests)`, so the seal refuses an undeclared `readPermission`.
- The registered `schemaExtensionReads` asks `readPermission` through `containerPermissionChecker(container)`.
