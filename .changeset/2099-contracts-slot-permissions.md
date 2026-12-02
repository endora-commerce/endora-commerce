---
'@endora-commerce/contracts': minor
---

**A slot field's permissions are the server's: `slotPermissions` is served, and the contribution's codes are deprecated** (issue #2099, `specs/193-admin-form-extensions/` D-300.91). A deprecation, with a behaviour change (below).

- `EffectiveFormsResponseSchema`'s `forms[]` gains an optional `slotPermissions: { key, writePermission }[]` (new `EffectiveSlotPermissionSchema`, type `EffectiveSlotPermission`): per slot wire key `<moduleId>.<localKey>`, the code the module's `fieldSlotHook({ writePermissions })` names, which the server enforces. Absent means no slot of the form has one. Additive.
- **Deprecated:** `AdminFieldContributionSchema.writePermission` and `AdminFieldContributionSchema.readPermission` (the latter added by #2078 in this release). Both still parse and nothing reads them. Old: `{ key: 'code', …, writePermission: 'acme_erp:write', readPermission: 'acme_erp:read' }` on the slot contribution. New: `fieldSlotHook({ …, writePermissions: { code: 'acme_erp:write' } })` on the backend, and `adminReads: true, readPermission: 'acme_erp:read'` on the module's `defineColumnExtension` or loader registration; neither on the contribution.
- **Behaviour change.** The admin kit no longer renders a slot read-only for a contribution `writePermission` the hook does not enforce, and on an edit form no longer renders a slot whose module the host read did not serve. See the admin kit's entry.
