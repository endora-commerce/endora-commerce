---
"@endora-commerce/mod-shipments": minor
---

The buyer gets the shipment e-mail (`shipment_created`) on every installation. An instance made with `endora new instance` sent none, because only this repository's own composition gave the module a sender. Its default text says that a shipment has been prepared: it said the order had shipped and promised tracking details, which no e-mail sends. A text a shop has edited stays as it is. A composition that contributes `shipmentEmailSender` keeps sending the e-mail itself (#3109).
