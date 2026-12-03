---
'@endora-commerce/mod-organizations': minor
---

**The merge screen locks a value the administrator may not change** (issue #2094, `specs/193-admin-form-extensions/` T107, D-300.28). `POST /api/v1/admin/organizations/:id/merge-preview` answers `writable` on each offered field, from the organization field set's effective `writePermission` resolved against the requesting administrator through the form registry. On the review step a field that is not writable keeps the survivor's value, its other option is disabled, and the row says "You do not have permission to change this field", so the start is no longer refused with `403 FIELD_WRITE_FORBIDDEN` for a choice the screen could have prevented. Validation rules (`422`) are still judged at the start. `organizationDetailsPort.previewMerge` does not judge it and answers no `writable`.
