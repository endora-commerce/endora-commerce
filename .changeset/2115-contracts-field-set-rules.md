---
'@endora-commerce/contracts': minor
---

**The effective forms carry each field set's server-enforced rules** (issue #2115, D-300.90, `specs/193-admin-form-extensions/` `contracts/field-overrides.md` §2). `EffectiveFormsResponseSchema` gains an optional `fieldSets: EffectiveFieldSetRules[]`, one `{ id, fields }` per field set whose owner is present, each field an `EffectiveFieldRule` — `{ key, validation?, requiredWhen?, writePermission?, overriddenBy }`, picked from `EffectiveFieldSchema`. The key is absent when no field set has a server-enforced rule, so a reader that ignores it is unaffected. New exports: `EffectiveFieldRuleSchema`, `EffectiveFieldSetRulesSchema` and their types.
