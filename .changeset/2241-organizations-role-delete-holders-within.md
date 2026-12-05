---
"@endora-commerce/mod-organizations": patch
---

`organization_role.delete` reads the deleted role's holders on its own transaction, through `customerAccountRoleCommandPort.holdersOfWithin` (issue #2241). Before, it read them through `holdersOf` on a second pooled connection while its transaction held the Organization `for update`, so every role deletion held two connections at once. It now also sees a holder that a parent Command wrote earlier in the same transaction: run as a child, the deletion moves that holder, or refuses `422 ORGANIZATION_ROLE_REPLACEMENT_REQUIRED` when no replacement is named, instead of failing the role row's foreign key with `23503`. The lock order is unchanged.

Not on a published subpath, for code that builds it by hand from the package's `dist` files: `DeleteOrganizationRoleCommandDeps.accounts` and `OrganizationRoleServiceDeps.customerAccountRoles` now pick `holdersOfWithin` instead of `holdersOf` from `CustomerAccountRoleCommandPort<EntityManager>`.
