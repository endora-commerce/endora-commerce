---
"@endora-commerce/mod-inventory": minor
"@endora-commerce/mod-orders": patch
---

**Breaking.** A module that implements `InventoryReservationApplyPort` must add `lockStockForPlacement` (below). Order placement reads and locks its stock rows with one statement instead of one per line and candidate warehouse, twice (issue #2898). A basket of 100 stock-tracked lines over 10 candidate warehouses sent 2101 statements to `stock_levels` while it held the locks; it now sends 2, one locking read and one update.

- New `InventoryReservationApplyPort.lockStockForPlacement(em, { lines, warehouseIds })` (`@endora-commerce/mod-inventory/ports`): one `select … for update` over every line and warehouse, ascending by (product, variant with product-level rows first, warehouse) — the order a stock synchronisation's completion and `releaseForOrderItems` lock rows in. It answers one `PlacementLineStockSnapshot` (`productId`, `variantId`, `warehouseId`, `available`) per distinct line and warehouse, `0` where no row exists, from the values read under the lock. A basket above 1000 lines is read in several statements in the same order. `em` must be inside the caller's open transaction.
- `reserveForPlacement` on the same `em` writes to the rows `lockStockForPlacement` read without reading them again. Before, every allocation ran a `findOne` of its own: the identity map is keyed by the primary key, so a lookup by product, variant and warehouse always went to the database.
- `orders` plans each line against what the lines before it took, so two lines of the same product and variant still see each other's reservation. Planning, refusals (`409 STOCK_UNAVAILABLE` and its details) and answers are unchanged, and a product that does not track stock locks nothing.
- `InventoryReservationApplyPort.lockAvailabilityForPlacement` is deprecated: `orders` no longer calls it. Call `lockStockForPlacement(em, { lines: [{ productId, variantId }], warehouseIds })` instead. Until it is removed, it answers through the same ordered read.
- A module that implements `InventoryReservationApplyPort` itself, for example a test double or an overlay that binds its own `inventoryReservationApplyPort`, must add `lockStockForPlacement`, because order placement now calls it and no longer calls `lockAvailabilityForPlacement`. A module that only calls the port is not affected. Ruled under D-307.
