---
"@endora-commerce/mod-orders": minor
---

**BREAKING** for an implementation of the port outside this package (see the `@endora-commerce/contracts` note): `OrderExternalReferencePort` gains the required `listItemsSyncedBy`. Ruled under D-307.

`orderExternalReferencePort.listItemsSyncedBy(system, orderItemIds, notAfter)` answers, for the given order lines, those whose order has a `synced` external reference from `system` recorded at or before `notAfter`, with their `productId` and `variantId` (`specs/219-erp-stock-sync/`). It reads under the caller's tenant context: the system context sees every organization, a single-organization one only its own. `inventory`'s stock synchronisation uses it to release the allocations of orders an ERP already holds.

Order placement now locks every stock row it can take before planning the lines, ascending by (product, variant, warehouse) — the order a stock synchronisation's completion and a cancellation's release take them in — so a basket whose lines are in the opposite order no longer deadlocks with either. The answer of a placement is unchanged.
