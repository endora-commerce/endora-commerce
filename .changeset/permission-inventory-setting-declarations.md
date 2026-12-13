---
"@endora-commerce/mod-admin-roles": patch
---

The permission inventory scanner (`scanEnforcedPermissionGates`) reads a setting's `readPermission` and `writePermission` in a `defineModuleSettingsManifest({ … })` call as an enforcement site, since the generic Settings routes ask for those codes. A code a module declares only on a setting now counts as enforced.
