---
'@endora-commerce/contracts': minor
---

**`PROJECT_FORMS.edit` is declared** (`specs/193-admin-form-extensions/` T143; FR-080; D-300.64, D-300.67). Additive only.

- `PROJECT_FORMS.edit` (`project.edit`, mode `edit`, over the `project` field set) has one section, `overview`, with `description`, `startOn` and `visibility`, in the order the Project page's *Overview* shows them. A module may anchor a slot field on it, and a deployment may override what each field's `accepts` invites (presentation only, as for `project.create`).
