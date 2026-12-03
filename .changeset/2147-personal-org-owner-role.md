---
"@endora-commerce/mod-customer-accounts": patch
"@endora-commerce/mod-customers": patch
"@endora-commerce/contracts": patch
---

A customer moved back into their own personal organization gets the role provisioning gave them,
**Administrator**, not **Member** (issue #2147).

- `MembershipPort.changeOrganization` in the mode `move` (`customer_account.organization.change`)
  with no `organizationRoleId` now resolves the target's predefined *Administrator* role when the
  target is a personal organization, and its *Member* role otherwise. Only the owner may join a
  personal organization (#1407), so this is the owner coming back. A role the caller names is kept.
- `POST /api/v1/admin/customers/:id/organization` with the customer's own personal organization
  names no role, so the owner returns as its *Administrator*. Assigning the owner to the personal
  organization they already stand in no longer demotes them to *Member*. Assigning to a company is
  unchanged.

`MembershipChangeInput.organizationRoleId`'s doc comment states the new default. No setting,
permission, migration or signature changes.
