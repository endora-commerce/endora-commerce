---
'@endora-commerce/mod-catalog': minor
---

**The product editor's *Identity* section renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P4, T062 – T064; FR-121, FR-122, D-300.35).

- The *Details* tab's *Identity* section (type, attribute set) is laid out by the admin kit's `DeclaredFormSection`, as *Content* and *Availability* already are. A deployment's or an operator's overrides apply to it at Global, Channel and Channel × language alike: a relabelled, explained, moved or read-only field, a hidden attribute set, and a module's slot field at its anchor, saved at Global by the editor's one Save. Each field is still the editor's own global-only field — below Global it shows the Global value read-only, as before — and with no override and no slot the section is unchanged.
- The SKU is no field of the product field set: it stays first in the section, outside the form, and accepts no override. It keeps the section shown whatever the form hides.
- **No zone changes.** `product.editor.details.before` and `product.editor.field.after` render where they did, under the same names and with the same props; the *Identity* section mounts no zone, as before. A contributor needs no change.
- **No rule changes.** `type` keeps `label`, `help` and `position`; `attributeSetId` stays presentation only (D-300.35: no case asks for a rule on it). No writer is added.
