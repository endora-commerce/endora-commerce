---
'@endora-commerce/contracts': patch
---

`CustomerAccountCommandPort`'s doc comment now states the rule its callers follow: never resolve it for a route under a customer session (`specs/186-aggregate-ports/` research R-17.5). It names the two anonymous storefront flows that do resolve it, each behind its own gate: the registration `POST /api/v1/customers/register`, which calls `createStandalone`, and the token-gated invitation acceptance, which calls `create`. It also says that the e-mail verification link no longer calls this port. Documentation only; no type or behaviour changes (issue #1966).
