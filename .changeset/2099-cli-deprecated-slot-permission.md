---
'@endora-commerce/cli': minor
---

**`endora generate` warns `deprecated-slot-permission`** (issue #2099, `specs/193-admin-form-extensions/` D-300.80).

- A slot contribution that still sets `writePermission` or `readPermission`, which the admin kit no longer reads, is reported once per slot as the warning `deprecated-slot-permission`, naming each property. It fails nothing. The remedy moves a write code to the module's `fieldSlotHook({ writePermissions })` and a read code to its backend `adminReads` `readPermission`.
- `duplicate-slot-key` no longer compares `writePermission` between two contributions of one key on disjoint forms; it still compares `type`.
- `FormsSlot` (`@endora-commerce/cli/lib/admin-forms.js`) replaces `writePermission?: string` with `deprecatedPermissions?: readonly ('writePermission' | 'readPermission')[]`; `DEPRECATED_SLOT_PERMISSIONS` and `DeprecatedSlotPermission` are new exports. A deprecated property is detected whatever its value reads as, so a non-literal `writePermission` no longer makes the slot unreadable.
