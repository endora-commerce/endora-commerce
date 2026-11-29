---
'@endora-commerce/mod-crm': minor
---

**The Opportunity screens render the declared opportunity forms** (`specs/193-admin-form-extensions/` WP-E4).

- `crm` declares the `opportunity` field set and its two forms in its manifest and registers their writers, `crm.opportunity.create` and `crm.opportunity.update`, with `ctx.fieldSets`. A deployment's tightened rule on the set now binds the admin create, every inline edit, the admin API, `opportunityCommandPort` and the automatic creation for a placed document alike.
- `POST` and `PATCH /api/v1/admin/crm/opportunities[/:id]` accept `extensions`, handed to the hook modules on the action inside the one transaction; a key no present hook module claims is refused `422 COMMAND_EXTENSION_UNCLAIMED` before anything is written. A `PATCH` carrying `extensions` alone reaches the hooks with no field of the Opportunity changed.
- `GET /api/v1/admin/crm/opportunities/:id` accepts `?extensions=<moduleId>[,…]` and answers each named module's `adminReads` side-table value under `extensions`. Without the parameter the answer is unchanged.
- *New opportunity* and the Opportunity screen's facts render through the admin kit's `DeclaredFormSection`: a module may add a slot field at an anchor, and a deployment or an operator may relabel, move, hide or lock what the field set invites. With no override and no slot the screens are the ones they were. On the Opportunity screen, whose facts each save on their own, a slot field's value is saved by its own *Save added fields*.
- The lookup pickers forward `aria-required` to their combobox.
