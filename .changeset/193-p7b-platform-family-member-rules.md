---
'@endora-commerce/platform': minor
---

**Family-member rules** (`specs/193-admin-form-extensions/` WP-P7b, T113; D-300.88, D-300.89, D-300.92).

- **Effective forms.** A family member's entry in `forms[].members` carries `validation`: the merged conjunction of the member's present tightenings, as a declared field's `validation` is, on every form that shows the family. A member no tightening reaches carries none, and a response with no member tightening is unchanged.
- **Seal.** An override that sets `validation` on a family's own key (`attributeValues.*`) is refused with `override-not-accepted`, even when the family accepts `validation`, and the remedy names a member (`attributeValues.<code>`). The members' types are data, and the field-rule check reads a value only at the key a rule names, where no write has one for the family. A family's `label`, `help` and `position`, and a member's `validation`, are accepted as before.
- **Seal, no `required` on a member.** An override that targets a family member (`attributeValues.<code>`, in any family) and whose `validation` sets `required` is refused with `override-not-accepted`: whether a member applies to a record is data, and a create holds every rule in force, so it would refuse every create of a record the member does not apply to. The remedy points to the owner, which keeps that presence: for a catalog attribute, its Required setting on the attribute set. A member's `minLength`, `maxLength`, `pattern` and `format` are accepted as before.
