---
"@endora-commerce/admin-kit": minor
---

`DateInput`'s calendar opens where it can be seen. It still opens under its field, and now opens
over it when only the room over it is visible inside the containers that clip it (a dialog body, a
table's scroller) or the viewport, shifted left to end inside them. Where neither side has room — a
record's tab panel that hides its overflow — it is placed `fixed` against the viewport and follows
its field as the page scrolls. It is still drawn inline, never portalled, so inside a `ModalDialog`
it stays in that dialog's layer and focus trap. `data-placement` and `data-strategy` on the dialog
say where it went.

`DateInput` no longer derives the ids of its format description, error message and calendar from
the caller's `id`. A host that names its own message `${id}-error`, as `CustomFieldValuesPanel`
does, now reaches its own message instead of the field's empty one. No prop changes.
