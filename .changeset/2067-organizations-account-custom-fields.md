---
'@endora-commerce/mod-organizations': minor
---

Buyers can read and edit their Organization's custom fields on their account (issue #2067).

- `GET /api/v1/organizations/mine/custom-fields` answers every member the Organization's `customer`-audience fields with their values (never an internal one), labels in the request language, and `editable` for the fields open on `organization.account` when the member may edit them.
- `PATCH /api/v1/organizations/mine/custom-fields` with `{ values }` edits them. It needs the new organization permission `organizations.edit_custom_fields`, which is not a member default, so the Organization's administrators hold it. The write runs the `organization.set_custom_field_values` Command with the customer as the actor. A key not open on `organization.account` is refused `422 CUSTOM_FIELD_VALUE_INVALID` with `not_open_for_input`, naming the field; an empty required field the buyer did not send, and every internal field, never block the save.
