---
'@endora-commerce/mod-organizations': minor
---

`PersonalOrganizationProvisionApi` (the `./ports` subpath) gains four reads on the caller's `EntityManager` (issue #1966):

- `organizationWithin(em, organizationId, lock)` returns `{ id, isPersonal, deletedAt, mergedIntoOrganizationId }`, or `null` for an unknown or malformed id. With `lock: 'for_share'` it takes a share lock on the Organization's row for the rest of the caller's transaction, and it throws outside a transaction. With `'none'` it reads without a lock.
- `isOwnPersonalOrganizationWithin(em, organizationId, customerAccountId)` is `PersonalOrganizationPort.isOwnPersonalOrganization` on the caller's transaction.
- `predefinedRoleIdWithin(em, organizationId, kind)` and `findRoleWithin(em, organizationId, roleId)` are `OrganizationRoleReadPort.predefinedRoleId` and `.findRole` on the caller's transaction, rather than through the role cache.

A Command that read these through `organizationDetailsPort` or the role cache took a second pooled connection while its transaction held one, and did not see what the transaction had written. The role cache still answers permission checks and the read ports.

An implementation or a test fake of `PersonalOrganizationProvisionApi` outside this repository must add the four methods.

`organization.convert_to_company` (and `OrganizationCommandPort.convertToCompany`, the admin route behind it) now refuses a personal Organization that has no active, unblocked *Administrator*. That is the case when its member is blocked or deleted, and the refusal is `409 ORGANIZATION_CONVERSION_REFUSED` with the new token `no_active_administrator` (owner ruling on issue #1966). A company with no active administrator could never be administered. Before, the check skipped deleted members, did not look at blocked ones, and let the conversion through. The token is declared in the manifest and has its English and Polish message.
