---
'@endora-commerce/platform': minor
---

**The boot no longer refuses an unused form-override grant** (owner ruling of 2026-12-01, issue #2098). This relaxes a boot refusal. `FormRegistry.seal` used to throw `InvalidFormOverrideGrantError` with reason `unused` for a `formOverrideGrants` entry that no `formOverrides` entry of the package targets. A `fieldBehaviours` entry may use the grant, and the boot never sees behaviours, so the refusal is removed. `check:admin-forms` and `endora generate` refuse an unused grant instead (`unused-grant`). `FormOverrideGrantIssue` loses `'unused'`; code that matched on that reason can drop the branch. The other refusals (`unknown-field-set`, `unknown-module`, `not-a-package`, `package-name-mismatch`) are unchanged.

**The effective forms name the modules admitted to contribute behaviours.** Each served form carries `behaviourModules`: every `deployment` module and every package granted the form's field set, the owner excluded, sorted, with presence applied, so a switched-off module is absent. `SealedFieldSet` gains `behaviourModules` (before presence). `./lifecycle` also exports `moduleOriginOf`.
