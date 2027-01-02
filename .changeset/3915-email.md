---
'@endora-commerce/mod-email': minor
---

New port `emailDeliveryErasurePort`: another module's erasure pass forgets an address an anonymised customer gave it, in the log of the e-mails about the records it names and of those that name the account. The module checks that the account is anonymised, and leaves an address another live account has. `emailDeliveryMessageErasurePort.anonymizeForMessage` may be called by an erasure pass too, for message ids that begin with the calling module's id and a hyphen.
