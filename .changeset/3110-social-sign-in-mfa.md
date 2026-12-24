---
"@endora-commerce/mod-mfa": patch
---

Sign-in with Google and Microsoft works on every installation that configures it. An instance made with `endora new instance` had none of its routes, whatever `MFA_OAUTH_*` and the settings said, because only this repository's own composition told the module which accounts such a sign-in may end in. The module now asks `customer_accounts` and `admin_users` itself; a composition that contributes `mfaSocialAccountResolvers` keeps its own (#3110).
