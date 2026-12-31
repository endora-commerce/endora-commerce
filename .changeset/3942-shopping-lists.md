---
'@endora-commerce/mod-shopping-lists': minor
---

When a customer account is anonymised, its shopping lists are deleted with their items and notes, and a daily pass does the same for accounts anonymised earlier. The package now needs `bullmq` and `ioredis`. The manifest declares `keepsPersonalDataWhileOff`: while the module is off, nothing is deleted.
