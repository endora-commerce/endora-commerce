---
'@endora-commerce/platform': minor
---

**`GET /api/v1/admin/form-extensions` and the *Form extensions* palette action** (`specs/193-admin-form-extensions/` WP-F; FR-072, US7, D-300.68).

- `_lifecycle` serves `GET /api/v1/admin/form-extensions` behind `platform.modules.read`, in its own `ungatedRoutes` call beside the effective forms, wherever the root composes a form registry. It lists every sealed form and each module's code overrides on it, with every module's live presence: a switched-off owner, declaring module or overriding module is listed with `moduleEnabled: false`, never dropped. Overrides are placed per form by the rule `overriddenBy` uses. It sends no `ETag` and never reads the operator layer.
- New pure `computeFormExtensions(sealed, isPresent)` beside `computeEffectiveForms`, exposed as `FormRegistry.formExtensions()`; before the seal it answers `{ forms: [] }`.
- New `_lifecycle` palette action `open-form-extensions` on `/platform/form-extensions`, under `platform.modules.read`.
- New bundle keys `actions.openFormExtensions.*` and `platform.formExtensions.*` in `_lifecycle`'s English and Polish bundles.
