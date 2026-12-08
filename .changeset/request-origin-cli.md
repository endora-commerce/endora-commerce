---
"@endora-commerce/cli": patch
---

The deployment notes `endora new` writes and `endora install` prints say that `CORS_ALLOWED_ORIGINS` also decides which pages may send the API a write that carries cookies, and that the admin session cookie is `SameSite=Strict`.
