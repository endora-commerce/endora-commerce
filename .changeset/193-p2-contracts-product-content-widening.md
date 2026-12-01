---
'@endora-commerce/contracts': minor
---

**`PRODUCT_FIELD_SET`'s Content fields accept server-enforced overrides** (`specs/193-admin-form-extensions/` WP-P2, T110; D-300.35). Additive only.

- `name`, `description` and `urlKey` now accept `validation` and `writePermission` beside the presentation kinds they already accepted. A deployment's form override may tighten them (a shorter `maxLength`, a `pattern`, `options`, a `format`) and guard them with a permission code. Every other product field stays presentation only until the editor section that shows it adopts the declared form.
- A tightened rule binds every write of the field, at every scope it is written at (Global, Channel, Channel × language): the admin create and `PATCH`, the editor's scoped save, the scoped import, the duplicate (its copied overrides and the URL key it derives included), the copy of a value to other channels, and the URL-key write. `required` binds the Global value only.
- `PRODUCT_FORMS.edit` (`product.edit`) is unchanged; `catalog` now lists it in its manifest (see the `mod-catalog` changeset).
