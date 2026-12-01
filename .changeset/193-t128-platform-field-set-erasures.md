---
'@endora-commerce/platform': minor
---

**A field set's owner may declare erasures** (`specs/193-admin-form-extensions/` T128; D-300.54; constitution 4.7.0 XV). Additive only.

- `FieldSetRegistration` (`ctx.fieldSets`) gains an optional `erasures: readonly { action, objectType }[]`: the owner's Commands that remove or overwrite personal data to meet a legal or retention obligation. An erasure is never a writer, so no deployment's narrowed `validation`, `requiredWhen` or `writePermission` refuses it. It still runs on the Command Bus and is audited.
- Only the set's owner can declare one, because only the owner may register the set (`foreign-field-set-registration`).
- New composition refusal `erasure-is-writer` (in `FORM_COMPOSITION_CODES`): an action listed both in `erasures` and as a writer of the same set. A registration without `erasures` seals exactly as before.
- An erasure does not count as a writer for `accepts-unenforceable`: a field that accepts a server-enforced kind still needs a registered writer.
