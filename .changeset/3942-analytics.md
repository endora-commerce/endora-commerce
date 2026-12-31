---
'@endora-commerce/mod-analytics': minor
---

When a customer account is anonymised, its events stay for the counts but lose the account id, the session id and `properties`, and a daily pass does the same for accounts anonymised earlier. The module now depends on `customer_accounts`, and the package needs `bullmq` and `ioredis`. The manifest declares `keepsPersonalDataWhileOff`: while the module is off, nothing is cleared.
