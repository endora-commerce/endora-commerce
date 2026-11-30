---
'@endora-commerce/contracts': minor
---

**`ModuleManifestSchema` gains the optional `ruleCheckActions`** (issue #2030, owner ruling on #2086, `specs/193-admin-form-extensions/` `contracts/field-rules.md` §2). Additive. It lists the module's rule-check-only actions: Commands it runs that are never hookable and that a field set may register as a `ruleCheckOnly` writer. A listed action belongs to the listing module. `defineModuleManifest` refuses an action listed twice, and an action the same manifest also declares in `hookableActions`.
