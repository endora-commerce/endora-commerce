---
"@endora-commerce/mod-customer-accounts": patch
---

`POST /api/v1/communication-consents/withdraw` has a limit of its own, 6,000 requests a minute per address, the newsletter unsubscribe's figure: a mail program's one-click unsubscribe (RFC 8058) is sent from its provider's servers, so many recipients arrive from one address. `POST …/withdraw/check` keeps 60 per 10 minutes, now counted on its own (#3029).
