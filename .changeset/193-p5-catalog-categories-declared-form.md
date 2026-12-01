---
'@endora-commerce/mod-catalog': minor
---

**The product editor's *Categories* section renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P5, T062 – T064; FR-121, FR-122, D-300.35).

- The *Details* tab's *Categories* section is laid out by the admin kit's `DeclaredFormSection`, as *Identity*, *Content* and *Availability* already are. A deployment's or an operator's overrides apply to it at Global, Channel and Channel × language alike: a relabelled, explained, moved, hidden or read-only field, a field of another section moved into it, and a module's slot field at its anchor, saved at Global by the editor's one Save. The field is still the editor's own global-only field — the category tree picker at Global, the product's categories by name, read-only, below it, as before — and with no override and no slot the section is unchanged.
- A read-only override shows the categories by name, without the tree. A section whose only field is hidden and which holds no slot is not shown, its heading included.
- **No zone changes.** `product.editor.details.before` and `product.editor.field.after` render where they did, under the same names and with the same props: the `categories` mount stays in the field's notes, after the picker, at Global. A contributor needs no change. Hiding the field hides its notes, the mount with them, as hiding the description already does.
- **No rule changes.** `categories` stays presentation only (D-300.35: no case asks for a rule on it), though every writer of it is registered. No writer is added.
