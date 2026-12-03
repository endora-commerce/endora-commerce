---
'@endora-commerce/platform': minor
---

**A field set's `writePermission` can be read ahead of a write** (issue #2094, `specs/193-admin-form-extensions/` T107). The form registry, resolved as `formRegistry`, implements the new `FieldWritePermissionReader` exported from `@endora-commerce/platform/kernel`: `forbiddenFields(fieldSetId, keys, actor)` answers each key the actor may not change under the `writePermission` in force (the owner's, or a present module's), as `ForbiddenField` entries `{ key, permission, reason }`. It asks the composition's permission checker, as the field-rule check does, and gives the same answers: an administrator through `admin_roles`, a system actor exempt, a bound API key refused. It answers nothing for an unknown set or before the seal. It is a read for screens; the field-rule check on the write remains the control.
