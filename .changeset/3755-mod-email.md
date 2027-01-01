---
'@endora-commerce/mod-email': minor
---

Issue #3755 — `emailDeliveryMessageErasurePort`: the delivery records of one message id lose their
recipient, subject, context and error text, each audited as `email_delivery.anonymized`. For a message
sent to an address after it was erased, such as `newsletter`'s erasure notice, whose other records are
not the sender's to touch.
