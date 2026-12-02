---
'@endora-commerce/admin-kit': minor
---

**`useEffectiveFieldRules(fieldSetId)` reads a field set's server-enforced rules** (issue #2115, D-300.90, `specs/193-admin-form-extensions/` `contracts/field-overrides.md` §2). It reads the effective forms' new `fieldSets` through the existing `EffectiveFormsProvider`, asks for the first fetch on mount as `useEffectiveForm` does, and returns `{ rules, status }`, with `rules` `undefined` while unknown, when the set's owner is off, or when no key has a rule. It is for a surface that edits a field set's core keys without being a declared form: such a surface works out read-only from its own session permissions and checks `clientFieldViolations` over the keys it holds. `EffectiveFormsContextValue` gains `fieldRulesOf(fieldSetId)`.

`clientFieldViolations` and `isEffectivelyRequired` now accept an `EffectiveField` or a `ClientFieldRule` (new export): an `EffectiveFieldRule` with an optional `control`. A declared form's call, `EffectiveField` object literals included, compiles and behaves as before; a rule with no control runs no integer check.
