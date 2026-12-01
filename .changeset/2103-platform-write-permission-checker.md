---
'@endora-commerce/platform': patch
---

**An administrator who holds a field's `writePermission` may write it over HTTP** (issue #2103). Fix only; no published type changes.

- `FormRegistry` asked a `writePermission` through the request's platform scope by default. That scope is a child of the process root, which `composeApp` leaves empty, so it resolved no `permissionService` and every administrator was refused `403 FIELD_WRITE_FORBIDDEN`, holders included. `composeApp` now passes `permissionChecker: containerPermissionChecker(container)`, so the field-rule check asks the composed `admin_roles`.
- `fieldSlotHook` asks its `writePermissions` of the same checker. The Command Bus hands each `beforeCommit` hook the permission checker of the field-rule check source the hook registry carries, so the hook context is unchanged. Outside a bus, or on a bus with no source, the hook falls back to the platform scope as before.
- `FormRegistry` exposes the checker it uses as `permissionChecker`, and `CommandHookRegistry` answers it as `fieldPermissionChecker()`. Both are on `@endora-commerce/platform/composition` only.
