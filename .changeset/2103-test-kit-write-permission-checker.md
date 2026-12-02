---
'@endora-commerce/test-kit': patch
---

**`composeTestServer` asks a `writePermission` as `composeApp` does** (issue #2103): its form registry is built with `permissionChecker: containerPermissionChecker(container)`, so an administrator who holds a field-set override's `writePermission`, or a `fieldSlotHook` slot's, writes the field, and one who lacks it is refused `403 FIELD_WRITE_FORBIDDEN`.
