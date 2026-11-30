---
'@endora-commerce/platform': minor
---

**`fieldSlotInputInvalid(moduleId, [{ key, message }])`** on `@endora-commerce/platform/kernel` (`specs/193-admin-form-extensions/` `contracts/field-slots.md` §4, D-300.59). A slot module's cross-key invariant lives in its hook's `write`, checked against the stored row merged with the incoming keys; the builder refuses it with the platform's `422 FIELD_SLOT_INPUT_INVALID`, one `details[]` entry per key at `extensions.<moduleId>.<key>`, so an inline-edit host says it at the field that was saved. Additive.
