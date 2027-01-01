---
'@endora-commerce/mod-inventory': minor
---

When a customer account is anonymised, the back-in-stock requests the customer made while signed in are deleted, and a daily pass does the same for accounts anonymised earlier. Requests of guests stay. The manifest declares `keepsPersonalDataWhileOff`: while the module is off, nothing is deleted.
