---
'@endora-commerce/mod-catalog': minor
---

**The product editor's *Availability* section renders through the declared form `product.edit`** (`specs/193-admin-form-extensions/` WP-P3, T062 – T064, T112; FR-121, FR-122, D-300.35, D-300.36).

- The *Details* tab's *Availability* section (status, visibility, publication window) is laid out by the admin kit's `DeclaredFormSection`, as *Content* has been since the previous release. A deployment's or an operator's overrides apply to it at Global, Channel and Channel × language alike: a relabelled, explained, moved, hidden or read-only field, and a module's slot field at its anchor, saved at Global by the editor's one Save. Each field is still the editor's own scoped field — scope, inheritance and the one Save are unchanged — and with no override and no slot the section is unchanged. A section whose every field is hidden, holding no slot, is not shown.
- **No zone changes.** `product.editor.details.before` and `product.editor.field.after` render where they did, under the same names and with the same props; the *Availability* section mounts no zone, as before. A contributor needs no change.
- The notice that slot values could not be read, and the note that slot values are set at Global, now show in the section that holds the slot field, rather than always in *Content*.
- **`product.scopes.update` is held to the product field rules**, as a scoped rule-check-only writer of `status`, `audience` and `window` (not hookable, and no module hook sees it): one check per scope it changes — the Global window, each Channel, each Channel × language status. It is the write behind `PATCH …/products/:id/scopes` and, per product, the bulk edit of a channel status. A status a tightened rule does not allow answers `422 FIELD_RULE_VIOLATION`, a status change by an operator without a `writePermission` the status carries answers `403 FIELD_WRITE_FORBIDDEN`, and either rolls the whole write back.
