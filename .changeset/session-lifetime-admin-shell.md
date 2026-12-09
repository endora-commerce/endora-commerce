---
"@endora-commerce/admin-shell": patch
---

`IdleLogout` tells the server an administrator is active: on mouse or keyboard activity it reads `GET /api/v1/admin/me` at most every five minutes, or every half idle window when that is shorter. The server now ends an administrator session idle for the `admin.idle_logout_minutes` window, and sees only requests, so an administrator working in a page that makes none — writing a long text — stays signed in.
