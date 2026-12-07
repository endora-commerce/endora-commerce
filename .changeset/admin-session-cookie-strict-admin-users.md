---
"@endora-commerce/mod-admin-users": patch
---

The admin session cookie set by `POST /api/v1/auth/admin/login` and restored by `POST /api/v1/admin/impersonation/end` is now `SameSite=Strict` (was `Lax`), through `ADMIN_SESSION_COOKIE_SAME_SITE`. The Admin UI's own calls are unaffected; a link to an API page followed from another site opens without the admin session.
