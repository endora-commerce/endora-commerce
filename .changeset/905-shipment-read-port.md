---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-shipments': minor
---

**Breaking.** `ShipmentReadPort` has a new required method, `hasShipmentOf(orderId)`: whether an order has a shipment other than a failed one (issue #905). A module that implements the port adds it; one that only calls the port changes nothing.
