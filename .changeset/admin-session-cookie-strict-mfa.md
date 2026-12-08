---
"@endora-commerce/mod-mfa": patch
---

The admin session cookie set after the second step and by the federated (Google / Microsoft) sign-in callback is now `SameSite=Strict` (was `Lax`), through `ADMIN_SESSION_COOKIE_SAME_SITE`. A federated sign-in still completes: the cookie is set on the provider's top-level redirect back, and the Admin UI's calls after it are same-site. The customer session cookie is unchanged.
