---
"@endora-commerce/mod-admin-roles": patch
---

`scanEnforcedPermissionGates` (`permission-inventory.ts`, the static inventory behind the "every assignable
code is enforced somewhere" check) now also counts the permission codes a module declares for the platform to
enforce (issue #2112): a `readPermission` on a `defineColumnExtension({ … })` declaration or an
`entityExtensionLoaders([{ … }])` entry, every code in a `fieldSlotHook({ writePermissions })` map, and a
`writePermission` on an entry of a manifest's `formOverrides`. Each is reported as an `enforcement` site of the
declaring module, and a value the scanner cannot resolve is reported `unresolved`. Before, a code used only that
way was reported as grantable but enforced by no gate. A slot contribution's deprecated `readPermission` and
`writePermission` in an Admin UI layer are still not counted: they are ignored at runtime. No runtime behaviour
of the module changes; the scanner has no runtime caller.
