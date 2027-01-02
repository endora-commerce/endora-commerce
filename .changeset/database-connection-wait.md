---
"@endora-commerce/contracts": minor
"@endora-commerce/platform": minor
"@endora-commerce/mod-i18n": minor
---

The wait for a database connection has a limit: 20 seconds. A request that reaches it is answered with the new `503 DATABASE_BUSY` and `Retry-After: 10`; a buyer reads that the shop is very busy and can try again. A background job that reaches it fails and is tried again as its queue says. Connecting to a database that does not answer ends after the same time.
