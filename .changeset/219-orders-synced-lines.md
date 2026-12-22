---
"@endora-commerce/mod-orders": minor
---

`orderExternalReferencePort.listItemsSyncedBy(system, orderItemIds, notAfter)` answers, for the given order lines, those whose order has a `synced` external reference from `system` recorded at or before `notAfter`, with their `productId` and `variantId` (`specs/219-erp-stock-sync/`). It reads under the caller's tenant context: the system context sees every organization, a single-organization one only its own. `inventory`'s stock synchronisation uses it to release the allocations of orders an ERP already holds.
