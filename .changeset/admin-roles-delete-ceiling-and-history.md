---
"@endora-commerce/mod-admin-roles": minor
---

Deleting a role on an administrator's behalf is held to that administrator's own permissions, as writing one already was: a role holding a permission the administrator lacks is refused with `403 ADMIN_ROLE_GRANT_EXCEEDED`, `details.permissions` naming the missing codes, and the role is kept. Every role write (`admin_role.upsert`, `admin_role.delete`) now runs through `CommandBus.run`, and its history entry records the role's code, name, permission codes and two-factor flag before and after. `AdminRoleService` takes the Command Bus as its fourth constructor argument in place of the `AuditPort`.
