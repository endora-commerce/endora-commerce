---
'@endora-commerce/mod-organizations': patch
---

`PersonalOrganizationProvisionApi.findRoleWithin` now reads the role from the database on every call (`refresh: true`), never from the caller's unit of work (issue #2234). `customer_accounts` reads a role again after waiting on its Organization, and must see a role deletion that committed meanwhile. The signature is unchanged.

The JSDoc of `organization_role.delete` now points to the lock order it relies on, stated on `customer_accounts`' `lockSubjectAndAdministrators`. Comment only.
