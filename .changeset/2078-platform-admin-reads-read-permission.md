---
'@endora-commerce/platform': minor
---

**Admin reads of extension data take an optional `readPermission`** (issue #2078). Additive only.

- `defineColumnExtension` and a loader registered with `ctx.entityExtensionLoaders` accept `readPermission`, a permission code, beside `adminReads: true`. The host's admin detail and list reads omit the module's `extensions.<moduleId>` key for an actor who lacks it, as for a module that is off. The request is not refused, the rest of the record still reads, and the loader is not called and the columns are not queried for that actor.
- The actor is the request's, asked as `fieldSlotHook` asks a `writePermission`: an administrator through `admin_roles`' checker, the system actor exempt, a bound API key refused, and no ambient context refused. `createSchemaExtensionReads` takes an optional `permissionChecker`, and the composition roots pass `containerPermissionChecker(container)`, newly exported from `@endora-commerce/platform/composition`, because a request's platform scope cannot resolve `permissionService`.
- New refusals: `read-permission-without-admin-reads` when a declaration or loader names `readPermission` without `adminReads: true`; `undeclared-read-permission` at seal when the code is declared neither by the module nor by a module in its dependency closure. `EntityExtensionLoaderRegistry` takes the vocabulary as `permissions`, derived with the new `entityExtensionPermissionsFrom(manifests)`. Without it, every `readPermission` is refused.
- `EntityExtensionLoaderRegistry` takes `columnReadPermissions`, the D2 column reader that `undeclared-read-permission` reads at seal, apart from `columnExtensions`, which stays the reader of `loader-and-columns-on-one-host`. `composeApp` passes `recordedSchemaExtensions` to both. `schemaExtensionContextRecorded` is newly exported from `@endora-commerce/platform/db` (D-300.69).
