---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-admin-users': minor
'@endora-commerce/mod-admin-roles': patch
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-product-visibility-rules': patch
'@endora-commerce/cli': patch
---

The role editor no longer steers a read-only quote request role away from `rfqs:see_all`, and says
when ticking a quote request code hides every product (#3238).

- A permission declaration may carry `requiresAnyOf`: groups of codes of which a role holding the
  permission needs one each. `GET /api/v1/admin/permissions` returns it, `missingPermissionRequirements`
  advises the first offered code of a group the role holds none of, the role editor says on the
  permission's row that it needs one of them, and the module reference lists it under *Also needs*.
- `rfqs:see_all` needs `rfqs:read` or `rfqs:handle`, where it needed `rfqs:handle`. A role holding
  `rfqs:read` and `rfqs:see_all` is advised nothing; a role holding `rfqs:see_all` alone is advised
  `rfqs:read`.
- The role editor hosts a new read-only zone, `admin_users.roles.editor.permissions`, beside its
  permission list, with the codes the role holds before it is saved (`AdminRolePermissionsZoneProps`).
  Product visibility rules uses it to say, while `rfqs:read` or `rfqs:handle` is ticked, that a role
  not mapped there sees no products.
