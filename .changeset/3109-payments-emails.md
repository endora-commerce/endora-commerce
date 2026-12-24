---
"@endora-commerce/mod-payments": minor
---

The buyer gets the payment e-mail (`payment_status_changed`) on every installation. An instance made with `endora new instance` sent none, because only this repository's own composition gave the module a sender. The e-mail names the payment status in its own language; it was always English. A composition that contributes `paymentEmailSender` keeps sending the e-mail itself (#3109).
