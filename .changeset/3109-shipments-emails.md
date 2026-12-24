---
"@endora-commerce/mod-shipments": minor
---

The buyer gets the shipment e-mail (`shipment_created`) on every installation. An instance made with `endora new instance` sent none, because only this repository's own composition gave the module a sender. A composition that contributes `shipmentEmailSender` keeps sending the e-mail itself (#3109).
