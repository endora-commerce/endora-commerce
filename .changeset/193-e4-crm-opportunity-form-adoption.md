---
'@endora-commerce/mod-crm': minor
---

**The Opportunity screens render the declared opportunity forms** (`specs/193-admin-form-extensions/` WP-E4).

- `crm` declares the `opportunity` field set and its two forms in its manifest and registers their writers, `crm.opportunity.create` and `crm.opportunity.update`, with `ctx.fieldSets`. A deployment's tightened rule on the set now binds the admin create, every inline edit, the admin API, `opportunityCommandPort` and the automatic creation for a placed document alike.
- `POST` and `PATCH /api/v1/admin/crm/opportunities[/:id]` accept `extensions`, handed to the hook modules on the action inside the one transaction; a key no present hook module claims is refused `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. A `PATCH` carrying `extensions` alone reaches the hooks with no field of the Opportunity changed.
- `GET /api/v1/admin/crm/opportunities/:id` and its `PATCH` accept `?extensions=<moduleId>[,…]` and answer each named module's `adminReads` side-table value under `extensions`. Without the parameter the answer is unchanged.
- *New opportunity* and the Opportunity screen's facts render through the admin kit's `DeclaredFormSection`: a module may add a slot field at an anchor, and a deployment or an operator may relabel, move, hide or lock what the field set invites. With no override and no slot the screens are the ones they were. On the Opportunity screen, whose facts each save on their own, each slot field is edited like a fact (the kit's inline mode): its own *Save* sends that one value as the edit's `extensions` under `If-Match`, the answer carries the rendered modules' values, and a conflict keeps the draft and shows the other writer's value. An override's help sits behind a help tip beside the fact, describing its *Edit* button and its control.
- The lookup pickers forward `aria-required` to their combobox.
- **The automatic creation for a placed document is held to a deployment's field rules** (D-300.60). When a rule refuses it, the outcome `refused-by-field-rule` is logged at warn with the document and the rule's details, and the subscriber completes. The Organization's default Sales Rep gets the bell notice `opportunity_auto_create_refused` — the document's kind, id and number, linking to the Order or Quote Request while that module is present. With no default Sales Rep, or the bell off, the warn log is the record.
- A create names a value mode it left at its default as no change of the actor's, so a `writePermission` on `valueMode` no longer refuses every create.
