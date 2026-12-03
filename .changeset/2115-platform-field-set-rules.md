---
'@endora-commerce/platform': minor
---

**`GET /api/v1/admin/effective-forms` serves each field set's server-enforced rules** (issue #2115, D-300.90, `specs/193-admin-form-extensions/` `contracts/field-overrides.md` §2). Beside `forms`, the body carries `fieldSets`: for each field set whose owner is effectively present — whether or not any form over it is served — every core key on which a merged validation, a `requiredWhen` or a `writePermission` is in force, with exactly the values a served form carries for that key. `overriddenBy` lists only the server kinds; the operator layer and presentation kinds never reach it, and slot keys are never listed. A set with no such key has no entry, and the key is absent when no set has one. It is computed in the same build as `forms`, so it shares the memo and the `ETag`.
