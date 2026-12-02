---
'@endora-commerce/platform': minor
---

**The slot projection** (`specs/193-admin-form-extensions/` issue #2080, FR-017, D-300.71 to D-300.78). In the replacement pattern the platform now sets a hidden core field from the slot value that replaces it, in the host's own Command. Additive: a composition with no projection behaves as before.

- `fieldSlotHook` takes an optional `projects: { fieldSet, mismatchCode, entries: [{ key, from, project, current }] }`. `key` is typed against the field set, `from` against the slot schema, and `project`'s result by `FieldValueOf`. `./kernel` exports `FieldSlotProjections` and `FieldSlotProjection`.
- `Command` gains an optional `fieldInput: { sent(), derive(values) }` (`CommandFieldInput` on `./commands`), and `FieldSetWriter` an optional `derivedInput: true`, the owner's per-writer consent.
- The Command Bus runs a projection step after the `extensions` check and before `capture`. It derives the core values into the owner's input, refuses a sent core value that disagrees with the module's `mismatchCode` at the core key, and refuses a slot value whose projection the action's writer does not write (`422 FIELD_SLOT_INPUT_INVALID`). After `run`, an agreement check runs first in `beforeCommit` and holds a write of the core field alone to the stored slot value. A field-rule refusal on a derived key is reported at the slot's path with `projectedOnto`.
- New composition refusals in `FORM_COMPOSITION_CODES`: `projection-unknown-field`, `projection-unknown-slot-key`, `projection-never-written`, `projection-scoped-writer`, `projection-writer-not-derivable`, `projection-conflict`, `derived-input-rule-check-only` and `projection-code-undeclared`.
- `CommandHookRegistry` gains `slotProjections()`, `useFieldProjections(source)` and `projectionSource(action)`. `FormRegistry` is the source, and `composeModules` attaches it beside the field-rule check. `formDeclarationsFrom` derives each module's `errorCodes`.
- `_lifecycle` declares and translates `FIELD_PROJECTION_INVALID`, and the `fieldSlots.notProjectedHere` sentence.
