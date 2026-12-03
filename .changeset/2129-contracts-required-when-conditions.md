---
'@endora-commerce/contracts': minor
---

**The effective forms serve each module's `requiredWhen` on its own** (issue #2129, D-300.94, `specs/193-admin-form-extensions/` `contracts/field-overrides.md` §2). `EffectiveFieldSchema` gains an optional `requiredWhenConditions: FieldCondition[]`: every present module's `requiredWhen` on the field, one per contribution, in module order, each exactly as declared and without de-duplication; absent when none is in force. `EffectiveFieldRuleSchema` picks it, so `fieldSets[].fields` carries it too.

`EffectiveField.requiredWhen` is deprecated since 0.114.0; use `EffectiveField.requiredWhenConditions` instead, and hold each condition on its own changed fields. It is still served for one release — a single contribution as declared, several as `{ any: [...] }` — and is absent when that combination would break the condition caps (depth 4, 16 leaves).

New shared test vectors: `REQUIRED_WHEN_CONTRIBUTION_VECTORS` and `RequiredWhenContributionsVector` in `@endora-commerce/contracts/admin-forms.vectors`.
