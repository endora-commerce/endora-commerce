---
"@endora-commerce/platform": minor
---

Under `NODE_ENV=production`, `composeApp()` refuses to boot, before the database is opened, while a key the instance signs or encrypts with starts with `change-me` or is shorter than 32 bytes, naming every such variable in one message: `SESSION_COOKIE_SECRET`, `NEWSLETTER_TOKEN_SECRET`, `REVALIDATE_SECRET`, `SETTINGS_SECRET_ENCRYPTION_KEY`, and every module input declared `secret` and `generable` (today `MFA_SECRET_ENCRYPTION_KEY` and `ASSETS_LIBRARY_HMAC_KEY`). `SESSION_COOKIE_SECRET` and `NEWSLETTER_TOKEN_SECRET` must be set; the others are checked when set. In production newsletter links are signed with `NEWSLETTER_TOKEN_SECRET` only — the fallback to the session key remains for development and test — and its declaration is now `requiredWhen` `NODE_ENV=production`. See the 0.115.0 upgrade notes.
