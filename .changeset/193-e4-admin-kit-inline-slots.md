---
'@endora-commerce/admin-kit': minor
---

**Inline slot fields for a host that saves each fact on its own** (`specs/193-admin-form-extensions/` D-300.59, `contracts/field-slots.md` §3.1, T135). Additive only.

- `useDeclaredForm` takes an optional `slotSave: { mode: 'inline', save(moduleId, key, value) }`. With it, each slot field renders in the kit's `InlineEdit`: display mode shows the value as text, formatted by the slot's `type` (or through the contribution's optional `display` component), never a read-only control; the editor is the slot component on the draft, wired as `FormField` wires a control. No client rule runs on a slot. A refusal is the inline error: every `details[]` entry of the slot's module joined in order (a cross-key entry shown on the saved field), the platform sentence for `403 FIELD_WRITE_FORBIDDEN`, otherwise the rejection's own message; the draft is kept. A save answered `COMMAND_EXTENSION_UNCLAIMED` leaves the module-off notice in the field's place and among `DeclaredFormNotices`. Without `slotSave`, slot values fold into the host's one request as before.
- `InlineEdit` gains `help`: a help tip beside the label whose text, `<labelId>-help`, describes the *Edit* button and — through the editor's new `describedBy` (help first, then the error) — the open control. `InlineEditPencil` gains `describedBy`; the idle label carries `labelId`.
- `FormFieldControlProps` gains an optional `aria-labelledby`, for a group editor.
- `TagMultiSelect` gains `placeholder` and `ariaDescribedBy`; `MultiSelect` gains `ariaDescribedBy`.
- Accessibility, from the designer re-check (T136): a failed inline save — a refusal or a `409` — gives the focus back to the control; the inline error region is mounted empty with the editor and named by the control only while it says something; the module-off notice that replaces a slot whose save found its module gone takes the focus; an empty slot is a hidden dash with "not set" said; a composite without a `display` component is said as `key: value` pairs; a slot is shown loading, with no *Edit*, while the host has not read its values (`extensions` is `null`).
