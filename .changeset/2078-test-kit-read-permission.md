---
'@endora-commerce/test-kit': minor
---

**`composeTestServer` judges and enforces admin-read `readPermission` as `composeApp` does** (issue #2078).

- The entity-extension loader registry is built with `permissions: entityExtensionPermissionsFrom(manifests)`, so the seal refuses an undeclared `readPermission`.
- The registered `schemaExtensionReads` asks `readPermission` through `containerPermissionChecker(container)`.
- The registry's new `columnReadPermissions` reader answers an empty list when the ORM recorded no column declarations, so the seal's `readPermission` check on D2 columns does not refuse a kit composition made without `mikroOrmConfigFrom` (D-300.69). The ORM the kit is handed is already open, so nothing can be recorded after it. `columnExtensions` still refuses, as before (D-300.23).
