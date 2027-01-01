---
"@endora-commerce/mod-custom-fields": minor
---

A text custom field can be marked as a web address (`specs/223-project-value-and-parties/`). One migration adds `custom_field_definitions.web_address` (`boolean not null default false`); its `down()` drops the column. No stored value changes in either direction.

- The admin definition routes accept `webAddress` on create and update and answer it on every definition. `webAddress: true` on a field that is not `text` answers `400 VALIDATION_FAILED` with one `details` entry at `webAddress`; a change of type away from `text` clears the mark.
- `CustomFieldValuePort.validateAndMerge`, `validateForCustomerInput` and `validateAndMergeForCustomerInput` refuse a **changed** value of a marked field that is not a web address with `wrong_type`, naming the field. A buyer's refusal keeps the code `wrong_type` and is worded with the address rule (`customFields.valueError.web_address`, English and Polish) rather than the general sentence. A stored value the write leaves out, or sends unchanged, is accepted, so a value stored before the mark never blocks a save. The carry port skips a value that is not an address into a marked target, as `value_invalid`.
- The definition apply seam (`applyCreate`, `applyUpdate`) holds the same rule and throws `web_address_unsupported`.
- The definition editor offers a *Web address* checkbox for a text field of a record type this module manages.
