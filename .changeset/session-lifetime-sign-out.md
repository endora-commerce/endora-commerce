---
"@endora-commerce/mod-admin-users": patch
"@endora-commerce/mod-organizations": patch
---

`POST /api/v1/auth/admin/logout` and `POST /api/v1/auth/customer/logout` end only the session the cookie's token proves. A cookie whose token does not match, or that names a session that has ended, ends nothing; the route answers 204 and clears the cookie, as it does for a request with no cookie.
