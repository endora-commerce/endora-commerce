---
"@endora-commerce/admin-kit": patch
---

`CustomFieldValuesPanel` marks a field the host refused through `fieldErrors` as invalid (issue
#2061): its input gets `aria-invalid="true"` and `aria-describedby` pointing at the refusal message
(`<fieldIdPrefix>-<key>-error`), so a host's "focus the first `[aria-invalid="true"]` control"
reaches it and a screen reader reads the message on focus (WCAG 3.3.1, 4.1.2). A multiselect is
now a `role="group"` named by the field's label and described by the message, with each option
marked invalid.

The panel no longer adds a live region of its own for a refusal: the per-field message was a
`role="alert"`, and the banner for a refused field it shows no input for was an assertive `Alert`,
so a refusal was announced again on top of the host's own refusal region. Both are now static
text; the host's region — or, in the panel's standalone mode with `save`, its own save-error alert —
announces the refusal once. A test that found the field message with `getByRole('alert')` finds it
by its text, or through the input's accessible description. No prop or export changes.
