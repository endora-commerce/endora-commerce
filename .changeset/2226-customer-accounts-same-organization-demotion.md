---
'@endora-commerce/mod-customer-accounts': patch
---

`customer_account.organization.change` in the mode `move` now refuses to demote an Organization's last active Administrator in place (issue #2226). This is the Command behind `MembershipPort.changeOrganization`. A move into the account's own Organization with a role other than *Administrator* is a role change, but the last-administrator guard ran only when the source and target Organizations differed. Such a call could leave an Organization with no active Administrator. It is now refused with `409 ORG_OWNER_DEPLETION` and the same message as a move out.

- The check is the one `customer_account.change_role` applies. The Organization's active administrators are locked with the account and counted.
- Personal Organizations are not exempt, because the Organization is not left.
- No Organization row is locked.

A move in place that promotes, or that names the role the account already holds, is unchanged. The mode `merge` is unchanged.
