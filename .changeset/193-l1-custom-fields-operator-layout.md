---
'@endora-commerce/mod-custom-fields': minor
---

**The operator form layout** (`specs/193-admin-form-extensions/` WP-L1, FR-090 – FR-100). Business operators can relabel, re-help, re-placeholder, move, hide or make read-only a field of an admin form at run time. Presentation only: no API accepts, refuses or answers anything differently (FR-100).

- A new table, `custom_field_form_layout_overrides` (platform-global, one row per form and field key, unique on both), created by this module's migration `Migration20261128T190224CustomFieldsFormLayoutOverrides`.
- Four admin routes: `GET /api/v1/admin/custom-fields/forms` and `GET /api/v1/admin/custom-fields/forms/:formId` (gated by `custom_fields:read`), `PUT /api/v1/admin/custom-fields/forms/:formId` and `POST /api/v1/admin/custom-fields/forms/:formId/reset` (gated by the new permission `custom_fields:forms`, "Manage form layout", which advises `custom_fields:read`). A refusal is `422 FORM_LAYOUT_OVERRIDE_INVALID` with `details: [{ path: 'fields.<i>.<kind>', code }]`; a row changed since it was read is `409 FORM_LAYOUT_VERSION_CONFLICT`. Both are declared and translated (en, pl).
- Writes are the Commands `custom_fields.form_layout.set` and `custom_fields.form_layout.reset`, both answering the per-row revert state that `custom_fields.form_layout.undo` restores, refusing a row whose `version` moved since. At boot the system Command `custom_fields.form_layout.rekey` rewrites rows on a live deprecated alias to the key, once per form. Audit state is names only: field keys, versions, kinds and the keys a position names.
- The module provides the `formLayoutOverrideSource` port both composition roots' form registries read: an in-process cache with a 60-second TTL, dropped and announced on `b2b:form-layout:changed` after every committed write.
