---
'@endora-commerce/platform': patch
---

**The form registry refuses a malformed erasure declaration at boot** (#2105; `specs/193-admin-form-extensions/` `contracts/field-rules.md` §2). Two new composition refusals on `FieldSetRegistration.erasures`, beside `erasure-is-writer`:

- `erasure-owner-mismatch` — the erasure's action is not an action of the field set's owner. Ownership is decided as for writers: the hookable declaration, then `ruleCheckActions`, then the action's namespace. A namespace typo (`customer_acount.anonymized`) and another module's action are now refused, and the message names the module that owns the action.
- `erasure-object-type-mismatch` — the erasure's `objectType` is not the one objectType every writer of the set writes. A set whose writers disagree, or that has no writer, admits no erasure.

An erasure grants no exemption by itself, so nothing changed at run time; a declaration that was silently wrong now fails composition instead. A typo in the verb of an action in the owner's own namespace (`customer_account.anonymised`) still resolves to the owner and is not caught at boot; the owner's derived writer test catches it. `customer_accounts`' declaration (`customer_account.anonymized`, `customer_account`) is admitted unchanged.
