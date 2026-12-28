---
"@endora-commerce/platform": minor
"@endora-commerce/test-kit": patch
---

**Breaking.** The checker that decides a field's `writePermission` and a module's `readPermission` is now a required input of a composition. Without it a composition used to look the checker up in the current scope, found none inside a request, and refused every administrator as if they lacked the permission. An instance that composes through `composeApp` changes nothing. Code that builds these itself passes `permissionChecker: containerPermissionChecker(container)`, from `@endora-commerce/platform/composition`:

- `new FormRegistry({ permissionChecker })` and `createSchemaExtensionReads({ permissionChecker, … })` throw when they are built without it;
- a `FieldRuleCheckSource` of your own must carry `permissionChecker`;
- registering a `fieldSlotHook` with `writePermissions` in a composition that mounts no form registry throws while the module registers, and a Command Bus that runs such a hook without a checker answers an error that names the hook's module, not `403 FIELD_WRITE_FORBIDDEN`.

A checker that answers `undefined` because `admin_roles` is off still refuses a guarded write and leaves out a guarded read (#2202).

`composeModuleForTest` asks the test's own container, so a test that supplies `permissionService` in `values` gets its answer.
