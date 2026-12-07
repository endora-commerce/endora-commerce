---
"@endora-commerce/contracts": minor
---

A setting may name the owning module's permission codes for the generic settings routes. Additive; nothing is renamed or removed.

- `SettingManifestEntrySchema` gains two optional fields, `readPermission` and `writePermission` (non-empty permission codes). Each is required **in addition to** `settings:read` / `settings:write` on `GET /api/v1/admin/settings`, `GET …/:code`, `PUT …/:code/value` and `DELETE …/:code/values`. Nothing is inferred: a setting without them answers to `settings:*` alone, as before.
- `SettingDtoSchema` gains the optional `missingWritePermission`: the declared write permission the caller lacks, present only then, beside `editable: false`.
