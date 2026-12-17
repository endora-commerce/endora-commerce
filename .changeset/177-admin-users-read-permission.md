---
"@endora-commerce/mod-admin-users": minor
---

A new permission, `admin_users:read` (*View admin users*), labelled in English and Polish.
`GET /api/v1/admin/admin-users` answers it beside `admin_users:manage`, so the shared
`AdminUserPicker` — the audit log's administrator filter — no longer needs the right to manage
accounts. Every other `/api/v1/admin/admin-users` and `/api/v1/admin/admin-roles` route, and
`GET /api/v1/admin/permissions`, stays on `admin_users:manage`; no role is given the new code.
`AdminModuleOptions` (`adminModule(options)`) and `AdminUsersAdminDeps` take a required
`requireAdminAny: RequireAdminAnyFactory`; the module's own composition resolves it from the
container, and a composition that calls `adminModule` itself passes the platform's any-of guard.
