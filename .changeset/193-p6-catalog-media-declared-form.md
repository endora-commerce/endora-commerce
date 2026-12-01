---
'@endora-commerce/mod-catalog': minor
---

**The product editor's *Media & files* tab renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P6, T062 – T064; FR-121, FR-122, FR-128, D-300.81, D-300.82).

- *Gallery* and *Attachments* are each a whole section, laid out by the admin kit's `DeclaredFormSection` as the *Details* tab's sections already are. A deployment's or an operator's overrides apply to them at Global, Channel and Channel × language alike: a label replaces the section's heading (its badge kept), a help text is the section's description line, a position puts one section before the other, and a hidden section is not shown. Neither accepts `readOnly`. The images, the files, their scoped fields and the add, remove and reorder actions are unchanged, and with no override the tab is unchanged.
- With both hidden, the *Media & files* tab is not offered, and `?tab=media` opens *Details*.
- **A position moves a field within its own tab only.** A field placed on another tab keeps its declared section and place. Another module's field placed on *Media & files* or *Attributes*, or next to a field moved there, is shown after the last *Details* field. Each tab shows one static notice naming every field it kept and the section the layout placed it in. Before this, a field moved onto *Media & files* was shown on no tab at all.
- **No zone changes.** `product.editor.field.after` renders before each section, as before, under the same name and with the same props (`fieldPath` `gallery` and `attachments`). A contributor needs no change. Hiding a section hides its zone with it, as hiding a *Details* field already does.
- **No rule changes.** `gallery` and `attachments` stay presentation only (D-300.35). No writer is added.
