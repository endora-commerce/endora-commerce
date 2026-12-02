---
'@endora-commerce/admin-kit': minor
---

**A declared form takes a slot's write and read permissions from the server** (issue #2099, `specs/193-admin-form-extensions/` D-300.91). A behaviour change for `useDeclaredForm`; its signature is unchanged.

- **Write.** A slot field is read-only exactly when the effective form's `slotPermissions` names a code for its wire key that the session lacks — the code the module's `fieldSlotHook({ writePermissions })` enforces. The contribution's deprecated `writePermission` is no longer read, so a code only the contribution named no longer greys the field out: nothing refused that write, which made the read-only field form-only access control.
- **Read.** On an edit form a slot renders only when the host read's `extensions` holds its module's key, as an object or `null`. An absent key — the module not opted into `adminReads`, off, or guarded by an `adminReads` `readPermission` the operator lacks — leaves the slot out, and it is never submitted. It stays in `extensionModules`, so the host keeps naming it in `?extensions=`. While `extensions` is `null` (the first read has not answered, or a re-read failed) slots still render, so loading and error layouts do not jump, but read-only and never submitted — a host that passed neither `slotsReadOnly` nor `slotSave` used to show them empty and editable, and a save overwrote the stored value; they become editable once the read arrives with their module's key. A create form renders its slots whatever `extensions` holds. The contribution's deprecated `readPermission` (#2078) is no longer read.
