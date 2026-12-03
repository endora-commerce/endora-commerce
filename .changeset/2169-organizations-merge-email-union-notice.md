---
'@endora-commerce/mod-organizations': patch
---

**The merge screen says before the start that the combined order-confirmation e-mails need a permission the administrator lacks** (issue #2169). When the union of both organizations' e-mails changes the survivor's list, `POST /api/v1/admin/organizations/:id/merge-preview` answers `orderConfirmationEmails: { writable, permission? }`, from the organization field set's effective `writePermission` on `orderConfirmationEmails`, asked of the form registry for the requesting administrator. When `writable` is `false`, the review step shows the read-only *Order confirmation e-mails (combined)* row with the permission an administrator needs to start the merge. Next and Merge stay enabled: the start's `403 FIELD_WRITE_FORBIDDEN` remains the control, and its refusal lands on the same row as before.
