---
"@endora-commerce/contracts": minor
---

New optional manifest field `activation.keepsPersonalDataWhileOff: true`, for a module that can be switched off and keeps customers' personal data while it is off: its erasure work waits until it is switched on again. `defineModuleManifest` refuses it on a `nonDeactivatable` activation. `ModuleListItem` gains the optional `keepsPersonalDataWhileOff` boolean that `GET /api/v1/admin/modules` reports for each module.
