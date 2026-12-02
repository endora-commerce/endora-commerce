---
'@endora-commerce/admin-kit': minor
---

**Declared forms apply a field behaviour only when the trust table and the target admit it** (issue #2098, `specs/193-admin-form-extensions/` R-13, `contracts/field-rules.md` §4). `useDeclaredForm` applies a `fieldBehaviours` entry when it targets the module's own slot field, or when its module owns the field set or is in the effective form's `behaviourModules`. On any target other than an own slot, the field must also accept `behaviour`. Any other behaviour is ignored before its chunk is loaded, with one `console.warn` per module and target in development. With no effective form, only the owner's and own-slot behaviours apply. Until now every switched-on module's behaviour applied. `UseDeclaredFormBaseOptions.fieldSet` accepts an optional `ownerModuleId`; pass the field set constant as before, and the owner's behaviours apply.
