---
'@endora-commerce/mod-email': minor
---

New port `emailDeliveryErasurePort`: another module's erasure pass forgets an address an anonymised customer gave it in the log of sent e-mails. The module checks that the account is anonymised, and leaves an address another live account has.
