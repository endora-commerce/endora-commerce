---
'@endora-commerce/mod-customer-accounts': patch
---

Deleting an Organization role no longer deadlocks against a concurrent role change (issue #2234). `organization_role.delete` holds the Organization and its role rows `for update` and then moves each holder through a `change_role` child. A standalone write that moved one of those holders to the replacement role locked the account first and waited on the role row at flush, so PostgreSQL aborted one of the two with `40P01`. This affected `change_role`, `promote_organization_admin`, a move within an Organization (`customer_account.organization.change`) and `CustomerAccountMemberWritePort.attachToOrganization`.

Every write that changes an existing account's role now takes the Organization the new role belongs to `for share` before it locks the account, and then reads the role again on its own transaction:

- `change_role` and `promote_organization_admin` take the account's Organization.
- A move within an Organization takes that Organization. A move into another Organization takes the target inside its existing lock step, after the personal-membership rule.
- The mode `merge` takes the survivor before it locks the account. It runs as its own Command, so its merge holds no Organization row for it.
- The attach takes the target after the personal-membership rule and before the write.

Behaviour:

- A role change, promotion, move or attach that names a role deleted while it waited now answers `404 NOT_FOUND` ("Organization role not found."). It used to fail with a foreign-key violation (`23503`).
- When the role change commits first, the deletion that waited now succeeds; it no longer finds the moved account among the holders.
- `promote_organization_admin` now locks the account and reloads it, like `change_role`. It answers `409 VERSION_CONFLICT` when another write changed the account's Organization or role while it waited.
- Two identical concurrent writes no longer conflict. When the reloaded account already holds the Command's own target (the same Organization and the role it was about to write), the Command answers as its no-op and records and emits nothing. This covers `change_role`, `promote_organization_admin` and a move. A double-submitted promotion or role change now gives one change, one audit entry and one event, instead of a `409 VERSION_CONFLICT` for the second call. Any other change of Organization or role while the Command waited still answers `409 VERSION_CONFLICT`.

The order is stated once, on `lockSubjectAndAdministrators` in `customer-account-role-rules.ts`. Its closing statement used to say that no `organizations` Command holding a row `for update` locks an account row. That was wrong: `organization_role.delete` does, through its `change_role` children. The statement now names that case and says why it cannot close a cycle.

Not on a published subpath, for code that builds them by hand from the package's `dist` files: `lockRoleOrganization`, `rereadRole`, `roleNotFound` and `AccountTarget` are new in `customer-account-role-rules.ts`. `lockSubjectAndAdministrators` takes an optional `target` and now answers `{ others, satisfied }`, and `lockMember` answers `satisfied` beside `lastAdministrator`, and `CustomerAccountMemberWriteService` now needs `organizationWithin` and `findRoleWithin` beside `assertMembershipAllowedWithin` from `PersonalOrganizationProvisionApi`.
