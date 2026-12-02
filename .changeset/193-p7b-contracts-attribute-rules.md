---
'@endora-commerce/contracts': minor
---

**The product attribute family accepts `validation`, and `product.update` hook data names the attributes a write changed** (`specs/193-admin-form-extensions/` WP-P7b, T113; D-300.35, D-300.88, D-300.89, D-300.92). Additive only.

- `ProductUpdateHookData.changedAttributeKeys`: the attribute codes whose stored value the write set, changed or removed, in code-point order, and `[]` when no attribute value changed. Values compare canonically, so a language map re-sent with its keys in another order is no change. `changedFields` still names `attributeValues` for any of them. A `beforeCommit` hook on `product.update` can now tell which attribute moved.
- `PRODUCT_FIELD_SET`'s `attributeValues.*` accepts `validation` beside `label`, `help` and `position`. A deployment's override names one attribute, `product.attributeValues.<code>`, and may cap its length, or narrow its characters with a `pattern` or its `options`. A member takes no `required`: whether an attribute applies to a product is its attribute set's, so make an attribute required with its Required setting on the attribute set. Every write of an attribute value is held to it: the admin create and `PATCH`, the bulk edit, the editor's scoped save and the scoped import at Global, Channel and Channel × language, the duplicate and the copy to other channels. A language-scoped attribute is held language by language, and a changed attribute is held in all its languages, because the attribute is one key. A length cap or a pattern binds text values only, so a number, yes/no or date attribute is never held to one.
- `validation` on the family's own key, `product.attributeValues.*`, is refused when the modules are composed: an attribute's type is data, so a rule on every attribute at once could not be held. The family still takes no `hidden`, `readOnly` or `writePermission`.
- `EffectiveMember.validation` is now served (see `@endora-commerce/platform`).
