---
'@endora-commerce/contracts': minor
---

**`PRODUCT_FIELD_SET`'s `status` accepts server-enforced overrides** (`specs/193-admin-form-extensions/` WP-P3, T112; D-300.35, D-300.36). Additive only.

- `status` now accepts `validation` and `writePermission` beside the presentation kinds it already accepted. A deployment's form override may narrow its `options` (for example to `inactive` only) and guard it with a permission code.
- A tightened rule binds every write of the status, at every scope it is written at: the admin create and `PATCH`, the editor's scoped save, the scoped import, the bulk edit, the duplicate, and the per-channel scopes write (`PATCH …/products/:id/scopes`, the bulk channel-status edit) at Channel and Channel × language. A `writePermission` is asked of a write that changes the status only.
- `audience` and `window` are composites and stay presentation only. `PRODUCT_FORMS.edit` is unchanged.
