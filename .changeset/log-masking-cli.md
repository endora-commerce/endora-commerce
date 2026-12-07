---
"@endora-commerce/cli": patch
---

The deployment files `endora new instance` writes describe `NEWSLETTER_TOKEN_SECRET` as required in production: the backend refuses to boot without it, or on a value under 32 bytes, rather than signing newsletter links with the session key.
