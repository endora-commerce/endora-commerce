---
'@endora-commerce/admin-kit': minor
---

`CategorySelect` takes three optional props it forwards to its combobox: `invalid` (sets `aria-invalid` and the destructive border), `ariaDescribedBy` (sets `aria-describedby`) and `ariaRequired` (sets `aria-required`). Inside a `FormField`, use the render-prop child to wire them, so the field's error describes the picker and focus-on-error reaches it: `{(control) => <CategorySelect id={control.id} ariaDescribedBy={control['aria-describedby']} invalid={control['aria-invalid'] === true} … />}`. Callers that pass none of them render as before.
