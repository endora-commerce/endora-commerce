---
'@endora-commerce/mod-organizations': patch
'@endora-commerce/mod-customer-accounts': patch
---

**Documentation for join requests and membership moves** (`specs/191-membership-join-requests/`, WP-7).

- `@endora-commerce/mod-organizations` ships a new page, `organization-join-requests.md`. It covers the settings, the registrant's and the deciders' sides, approving into a branch and who may choose it, the operator's queue, the notices, the policy point `organizations.registrationConflict`, the `organization.register` vs `organization.join_request.create` hook note, the `201` / `202` registration union, and both APIs. `organizations.md` gains a *Join requests* section.
- `@endora-commerce/mod-customer-accounts`: `customer_accounts.md` gains *Moving an account to another organization*. It describes `membershipPort` (`changeOrganization`, `detachToPersonal`, `changeCommand`), the event `customer_account.organization_changed.v1`, and the methods deprecated in 0.114.0.
