---
'@endora-commerce/contracts': minor
---

**The form-extensions read's response** (`specs/193-admin-form-extensions/` WP-F; FR-072, US7, D-300.68). Additive only.

- New schemas `FormExtensionsResponseSchema`, `FormExtensionsFormSchema`, `FormExtensionsFieldSchema`, `FormExtensionsOverrideSchema` and `FormExtensionsModuleSchema`, with their inferred types, for `GET /api/v1/admin/form-extensions`.
- Per form: `id`, `fieldSet`, `mode`, and `owner` and `declaredBy`, each `{ module, moduleEnabled }`. Per field: `key`, the declared `section`, `type`, `required`, `accepts` and `overrides`, one entry per module with `origin`, `kinds` (at least one) and `moduleEnabled`.
- The read is a report of what each module declares, switched-off modules included. No form renders from it; `EffectiveFormsResponseSchema` is unchanged.
