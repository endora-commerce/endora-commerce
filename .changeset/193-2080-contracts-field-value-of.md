---
'@endora-commerce/contracts': minor
---

**`FieldValueOf` and the slot projection's details** (`specs/193-admin-form-extensions/` issue #2080, D-300.72 to D-300.74). Additive only.

- New type `FieldValueOf<F, K>`: the TypeScript value of key `K` of a field-set declaration `F`. `enum` is the union of its literal `options`; `string`, `reference`, `date` and `datetime` are `string`; `integer` and `decimal` are `number`; `boolean` is `boolean`; an array type is a read-only array of its element; `composite` is `unknown`. `FieldValueOf<typeof ORGANIZATION_FIELD_SET, 'fulfilmentStrategy'>` is `FulfilmentStrategy`.
- `FieldRuleViolationDetailSchema` and `FieldWriteForbiddenDetailSchema` accept an optional `projectedOnto: string`. It is present when a slot projection derived the refused value; `path` is then the slot's `extensions.<moduleId>.<key>`.
- `ERROR_CODES` gains `COMMAND_FIELD_INPUT_MISSING` and `FIELD_PROJECTION_INVALID`, two 500s that mark an owner or slot-module defect in a slot projection.
