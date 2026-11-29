---
'@endora-commerce/admin-kit': minor
---

**Inline slot fields for a host with no one Save** (`specs/193-admin-form-extensions/` D-300.59, T135). Additive only.

- `useDeclaredForm` takes an optional `slotSave: { mode: 'inline', save(moduleId, key, value) }`. With it, each slot field renders in the kit's `InlineEdit`: the slot component read-only in display mode, on a draft in the editor, the host's `save` on *Save*, and a refusal as the inline error (the sentence the refusal's `details[]` gives the slot, else its message), the draft kept. Without it, slot values fold into the host's one request as before.
- `DeclaredFormController.inlineDraftsPending`: whether an inline slot field holds a draft not yet saved, for the host's unsaved-changes prompt.
- `InlineEdit` gains `help` (a line under the field, describing its *Edit* button and, through the editor's new `describedBy`, its control) and `onDraftChange`. `InlineEditPencil` gains `describedBy`.
- `TagMultiSelect` gains `placeholder` and `ariaDescribedBy`; `MultiSelect` gains `ariaDescribedBy`.
