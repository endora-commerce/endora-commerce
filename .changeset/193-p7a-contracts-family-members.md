---
'@endora-commerce/contracts': minor
---

**Family members in the effective forms and the form-extensions report** (`specs/193-admin-form-extensions/` WP-P7a, D-300.83 to D-300.85). Additive only: a response with no member override parses, and serialises, exactly as before.

- New `EffectiveMemberSchema` and type `EffectiveMember`: one family member (`attributeValues.color`) that a present code override, or an operator row in force, sets a kind on. It carries `key`, `family`, `label`, `help`, `position`, `overriddenBy` and `operatorKinds`, and an optional `validation` that is not served yet. It has no `section` and no `order`. `position` is `{ module, before }` or `{ module, after }`, naming another member of the same family; a position with both, with neither, or with a `section` is refused.
- `EffectiveFormsResponseSchema`'s forms gain an optional `members` list, in key order, absent when no member has a kind set.
- `FormExtensionsFieldSchema` gains an optional `members` list on a family key: each overridden member with its overrides, grouped as `overrides` is.
- `FORM_LAYOUT_VECTORS` gains a family-member vector, and `FormLayoutVector` an optional `family`, which marks a vector whose one section holds a family's live members in the host's order. Such a vector is run through `applyFieldMoves` and the admin kit's `declaredFamilyMembers`, not through the effective forms.
