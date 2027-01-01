---
'@endora-commerce/contracts': minor
---

`availability` of the external catalogue API has a new optional field, `backorder: true`: nothing is left, and the product can be ordered all the same (issue #3884). `InventoryAvailabilityPort` answers it for products and variants. `mayOrderBelowZero` is the one rule for it: the product's `backorderEnabled` and the channel's `inventory.allow_negative_stock`, both.
