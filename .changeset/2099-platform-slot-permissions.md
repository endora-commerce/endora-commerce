---
'@endora-commerce/platform': minor
---

**The effective forms serve each slot's write permission as `slotPermissions`** (issue #2099, `specs/193-admin-form-extensions/` D-300.80). No published type changes; two new composition refusals.

- `fieldSlotHook({ writePermissions })` is now the one write permission of a slot field the admin sees as well as the one the server enforces. `ctx.commandHooks` forwards each `fieldSlotHook` entry's `writePermissions` to the form registry, and `GET /api/v1/admin/effective-forms` serves them on every form of the field set the hooked writers write, as `forms[].slotPermissions: [{ key: '<moduleId>.<localKey>', writePermission }]`, in wire-key order. An entry of a module that is off is left out, and the property is omitted when none is left. A hook entry built by hand, not by `fieldSlotHook`, forwards nothing.
- **New refusals at composition** (`FormCompositionError`): `slot-write-permission-conflict` when two `fieldSlotHook`s of one module give one key of one field set different codes; `undeclared-slot-write-permission` when a code is declared neither by the module nor by a module it depends on, as `undeclared-read-permission` judges an `adminReads` `readPermission`. A composition whose slot hooks name a code of an unrelated module no longer boots: declare the code in the module's manifest `permissions`, or depend on the module that declares it.
- `FormDeclarationsInput` gains optional `permissionsByModule`, which `formDeclarationsFrom` derives from the manifests. A root that builds the form declarations by hand and seals slot write permissions passes it; without it every slot write permission is refused.
