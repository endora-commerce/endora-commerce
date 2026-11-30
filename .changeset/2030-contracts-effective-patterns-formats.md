---
'@endora-commerce/contracts': minor
---

**The effective forms serve every pattern and every format as a list** (issue #2030, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §1, `field-overrides.md` §2). Additive.

- `EffectiveFieldSchema.validation` is now `EffectiveValidationSchema` (type `EffectiveValidation`): `FieldValidationTighteningSchema` plus `patterns: string[]` and `formats: string[]`. Each lists every present module's pattern or format on the field, and a value holds only when it matches each pattern, tested on its own, and passes each format. Both keys are absent when nothing is in force.
- **Deprecated:** `EffectiveValidation.pattern` and `EffectiveValidation.format`. They are served for one more release, filled from the list's only element when it has exactly one, and absent otherwise. Old: `field.validation?.pattern`. New: `field.validation?.patterns ?? []`, testing each source on its own. Old: `field.validation?.format`. New: `field.validation?.formats ?? []`. A declared override (`FieldValidationTighteningSchema`) is unchanged: it still states one `pattern` and one `format`.
- `@endora-commerce/contracts/admin-forms.vectors` gains `FIELD_PATTERN_VECTORS` (`FieldPatternVector`): values against several patterns, including a backreference in each of two patterns and a group name two patterns share, which the server and the admin kit both run.
