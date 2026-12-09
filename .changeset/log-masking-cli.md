---
"@endora-commerce/cli": minor
---

The deployment files `endora new instance` writes describe `NEWSLETTER_TOKEN_SECRET` as required in production: the backend refuses to boot without it, or on a value under 32 bytes, rather than signing newsletter links with the session key.

They also hand the storefront service `STOREFRONT_COOKIE_SECRET`, the storefront's own key for its sealed second-factor enrolment cookies, with an empty example and `openssl rand -hex 32` beside it; no other service receives it. `endora new storefront` generates a value for it into the storefront's `.env`, as it does for every generable secret the storefront declares.
