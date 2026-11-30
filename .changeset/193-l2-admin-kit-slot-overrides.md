---
'@endora-commerce/admin-kit': minor
---

**Declared forms apply the operator layer's slot rows** (`specs/193-admin-form-extensions/` T095; D-300.17).

The effective forms carry an operator row on a slot field as `forms[].slots`. `useDeclaredForm` and `declaredFormLayout` now apply it to the slots they render:

- **label and help** — the operator's text in the reader's language replaces the contribution's own; without a text in that language the contribution's `labelKey` / `helpKey` stay (never another language's text, FR-092);
- **hidden** — the slot renders nothing and is not submitted; its own module's slots anchored on it keep their place;
- **position** — `before` / `after` k becomes the slot's anchor `{ field: k, position }`, and a section alone `{ section, position: 'end' }`; the slot keeps its `weight`.

An entry for a slot the form does not render is ignored. A form with no `slots` entry renders as before.

`UseDeclaredFormBaseOptions` gains an optional `effective?: EffectiveForm | null`: an effective form to lay out in place of the served one (the operator form layout screen's live preview of an unsaved layout); `null` lays out the declaration alone. Absent, the served form is used, as before.
