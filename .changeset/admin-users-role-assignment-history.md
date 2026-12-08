---
"@endora-commerce/mod-admin-users": patch
---

Creating an administrator account and editing one (`admin_user.create`, `admin_user.update`) run through `CommandBus.run`, and the history entry records the account's role (`adminRoleId`) and status before and after, so a role assignment shows which role was handed out. `DELETE /api/v1/admin/admin-roles/:id` passes the acting administrator as the grantor, so a role holding a permission they lack is refused with `403 ADMIN_ROLE_GRANT_EXCEEDED`. `adminModule` options gain a required `commandBus`.
