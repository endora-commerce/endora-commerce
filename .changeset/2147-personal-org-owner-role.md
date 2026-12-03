---
"@endora-commerce/mod-customer-accounts": patch
"@endora-commerce/mod-customers": patch
"@endora-commerce/mod-organizations": minor
"@endora-commerce/contracts": patch
---

The recorded owner returning to their own personal organization gets the role provisioning gave
them, **Administrator**, not **Member** (issue #2147). Nobody else gets it by default.

- `MembershipPort.changeOrganization` in the mode `move` (`customer_account.organization.change`)
  with no `organizationRoleId` resolves the target's predefined *Administrator* role only when the
  moving account is the one the personal organization records as its owner. In every other case it
  resolves the target's *Member*, as before: a company, another account already standing in a
  personal organization (a same-organization re-assign skips the #1407 membership refusal), and
  every member of a legacy personal organization that records no owner. A role the caller names is
  kept.
- `PersonalOrganizationPort.isOwnPersonalOrganization(organizationId, customerAccountId)` is new.
  It reads only and answers `true` only for a personal organization whose recorded owner is that
  account. It answers `false` for a company, an unknown id, another account and a personal
  organization with no recorded owner. **This is a minor change for implementers:** a class or
  test fake that implements `PersonalOrganizationPort` no longer type-checks until it adds
  `isOwnPersonalOrganization`. Callers are unaffected.
- `POST /api/v1/admin/customers/:id/organization` with a personal organization names no role and
  leaves the default to the Command. The owner returns as its *Administrator*, and assigning the
  owner to the personal organization they already stand in no longer demotes them to *Member*.
  Any other account keeps *Member*, so `customers:manage` alone grants no Administrator role.
  Assigning to a company is unchanged.

`MembershipChangeInput.organizationRoleId`'s doc comment states the new default. No setting,
permission, migration or existing signature changes.
