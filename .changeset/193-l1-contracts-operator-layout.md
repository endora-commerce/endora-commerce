---
'@endora-commerce/contracts': minor
---

**The operator form layout's wire shapes** (`specs/193-admin-form-extensions/` WP-L1, `contracts/operator-form-layout.md` §2, rulings D-300.6 and D-300.17). All additive.

- `SLOT_OPERATOR_KINDS` (`['label', 'help', 'position', 'hidden']`) and `SlotOperatorKind`: what an operator may set on a slot field.
- `EffectiveSlotOverrideSchema` / `EffectiveSlotOverride`, and an optional `slots` array on each form of `EffectiveFormsResponseSchema`: the operator rows on slot keys of present modules (`{ key, label?, help?, position?, hidden, operatorKinds }`, every text `source: 'operator'`). Absent means no such row; a reader that ignores it keeps today's behaviour.
- `formLayout` now honours `hidden` for a slot's wire key (`<moduleId>.<key>`) as it does for a core key: the slot renders nothing and keeps its anchor, so its own module's slots anchored on it still render. `FORM_LAYOUT_VECTORS` gains that case.
- The operator screen's API: `FormLayoutSetRequestSchema` (`{ fields: FormLayoutFieldInput[] }`, at most 200, each `{ key, version, labels?, helps?, placeholders?, position?, hidden?, readOnly? }`), `FormLayoutResetRequestSchema` (`{ keys? }`), `FormLayoutWriteResponseSchema` (`{ formId, operationId, rows }`, `operationId` `null` when nothing changed), `FormLayoutUndoResponseSchema` (`{ operationId, undoStatus, reverted, conflicts: [{ recordId, fieldKey, reason }] }`) with `FORM_LAYOUT_UNDO_CONFLICT_REASONS` (`changed_since_operation`, `missing`, `no-longer-valid`), `FormLayoutListResponseSchema`, `FormLayoutDetailSchema` (per field `core`, `code`, `operator`, `accepts`, `locks`, `status`, `notices`; slot rows in their own `slots` array, whose `status` is never `orphaned`), `FormLayoutOverrideRowSchema`, `FORM_LAYOUT_OVERRIDE_CODES`, `FormLayoutOverrideInvalidDetailSchema`, `FORM_LAYOUT_LOCK_REASONS`, `FORM_LAYOUT_ROW_STATUSES` and `FORM_LAYOUT_TEXT_LIMITS`.
- `ERROR_CODES` gains `FORM_LAYOUT_OVERRIDE_INVALID` (422, `details: FormLayoutOverrideInvalidDetail[]`), `FORM_LAYOUT_VERSION_CONFLICT` (409, `details.keys`) and `FORM_LAYOUT_OPERATION_ALREADY_REVERTED` (409).
- `FormLayoutOverrideSource` is now a published port: container name `formLayoutOverrideSource`, owner `custom_fields`.
