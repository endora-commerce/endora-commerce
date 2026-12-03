---
'@endora-commerce/mod-customer-accounts': minor
---

The account Commands now read the Organization and its roles on their own transaction, through `organizations`' `PersonalOrganizationProvisionApi` (issue #1966). This covers the depletion guard of `customer_account.blocked` and `.deleted`, the last-administrator guard of `change_role` and `remove_member`, `promote_organization_admin`, and the membership move `customer_account.organization.change`. Each read used to take a second pooled connection while the Command's transaction held one. A Command run as a child of a parent that has just written the Organization now sees that write, so the child no longer answers 404 for an Organization or role the parent created.

Behaviour: blocking or deleting an Organization's administrator now share-locks the Organization's row (`for share`) before it decides whether the Organization is personal. A concurrent conversion to a company is waited for, and the sole administrator of what is now a company is refused `409 ORG_OWNER_DEPLETION`. A member's block reads nothing of the Organization and does not wait. A move or a detach share-locks its source Organization after the target's membership rule. A merge reads both Organizations without a lock.

None of the following is on a published subpath. They change for code that builds them by hand from the package's `dist` files:

- `CustomerAccountCommandService` takes `organizationFacts` in place of `roles` and `isPersonal`. Its `personalOrganizations` dependency narrows to `provisionFor` and `assertMembershipAllowedWithin`.
- `createCustomerAccountRoleCommandPort` takes `organizationFacts` in place of `roles`, and `createCustomerRolePort` takes `organizationFacts` beside `roles`, which now serves only the member list.
- The membership Command's deps take `organizationFacts` in place of `roles`, `organizations` and `personalOwnership`.
- `organizationFactsOver(() => personalOrganizationProvisionApi)` builds `organizationFacts`.
