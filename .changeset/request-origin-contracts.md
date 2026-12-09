---
"@endora-commerce/contracts": minor
---

Adds `ERROR_CODES.REQUEST_ORIGIN_NOT_ALLOWED` (403): a state-changing request that carries cookies, sent from a page outside the deployment's configured origins. Adds `ADMIN_SESSION_COOKIE_SAME_SITE` (`'strict'`), the `SameSite` attribute every module that sets `ADMIN_SESSION_COOKIE_NAME` uses.
