---
'@endora-commerce/contracts': minor
---

**The product attribute family accepts `validation`, and `product.update` hook data names the attributes a write changed** (`specs/193-admin-form-extensions/` WP-P7b, T113; D-300.35, D-300.88, D-300.89). Additive only.

- `ProductUpdateHookData.changedAttributeKeys`: the attribute codes whose stored value the write set, changed or removed, in code-point order, and `[]` when no attribute value changed. `changedFields` still names `attributeValues` for any of them. A `beforeCommit` hook on `product.update` can now tell which attribute moved.
- `PRODUCT_FIELD_SET`'s `attributeValues.*` accepts `validation` beside `label`, `help` and `position`. A deployment's override names one attribute, `product.attributeValues.<code>`, and may cap its length, narrow its characters with a `pattern` or its `options`, or make it `required`. Every write of an attribute value is held to it: the admin create and `PATCH`, the bulk edit, the editor's scoped save and the scoped import at Global, Channel and Channel × language, the duplicate and the copy to other channels. A language-scoped attribute is held language by language, and `required` binds the Global value only.
- `validation` on the family's own key, `product.attributeValues.*`, is refused when the modules are composed: an attribute's type is data, so a rule on every attribute at once could not be held. The family still takes no `hidden`, `readOnly` or `writePermission`.
- `EffectiveMember.validation` is now served (see `@endora-commerce/platform`).
