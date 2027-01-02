---
"@endora-commerce/contracts": minor
---

Additive (#3976) — see *An order status a method names cannot be deleted* in the 0.119.0 upgrade notes. New types `OrderStatusReferenceSource` (`findReferences(statusCode)`), `OrderStatusReferenceHit`, `OrderStatusInUseReference` and `OrderStatusReferenceRegistryPort`, the registry `orders` publishes as `orderStatusReferenceRegistry`: a module whose records move orders to a status pushes a source into it from a boot hook and declares `contributes-to`. `ORDER_STATUS_IN_USE` gains the token `methods`, with `details.statusCode`, `methodCount`, `methodCodes` and `references` (`OrderStatusInUseReference[]`).
