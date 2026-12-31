---
'@endora-commerce/mod-comparisons': minor
---

When a customer account is anonymised, its comparisons are deleted, so their share links stop working, and a daily pass does the same for accounts anonymised earlier. The package now needs `bullmq` and `ioredis`. The manifest declares `keepsPersonalDataWhileOff`: while the module is off, nothing is deleted.
