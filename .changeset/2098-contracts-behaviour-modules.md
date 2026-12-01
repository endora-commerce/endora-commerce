---
'@endora-commerce/contracts': minor
---

**`EffectiveFormsResponseSchema` gains `forms[].behaviourModules`** (issue #2098, `specs/193-admin-form-extensions/` R-13). The field is additive and optional. It lists the modules other than the field set's owner that the form admits to contribute `fieldBehaviours`: the deployment's modules and the packages the deployment grants the field set, while they are present. Absent means none. A client that ignores the field is unaffected.
