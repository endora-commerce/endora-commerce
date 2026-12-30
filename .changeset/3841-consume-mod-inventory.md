---
"@endora-commerce/mod-inventory": minor
---

**Breaking.** `InventoryReservationApplyPort` has two new required methods, `consumeForOrderItems(em, { orders })` and `announceConsumed({ changes })` (#3841). A module that only calls the port is not affected. A class that implements it outside this package, such as an overlay's own `inventoryReservationApplyPort` or a test double, no longer compiles until it adds both. An implementation that keeps no stock answers `{ orders: <each order with consumed, units and leftToStockRun 0 and no lines>, changes: [] }` and announces nothing. Ruled under D-307.

`consumeForOrderItems` takes the pieces of a sent order off the stock: `on_hand` and `reserved` go down by each open allocation's quantity, both clamped at 0, and the allocation is stamped `consumed_at` and `released_at` with one instant, so what can be ordered never rises and a release skips it. An allocation of an order that a source system confirmed is left to that system's stock synchronisation in each warehouse the system has synchronised. `releaseForOrderItems` takes an optional `syncedSystems`, passed for a sent order: an allocation left to a system's stock synchronisation is then not released either, and is counted in the new optional `leftToStockRun` of the answer. Without it, every allocation still held is released, as before. `announceConsumed` sends one `inventory.adjusted.v1` per product, with `cumulativeBefore`, after the caller's commit, so a low-stock alert fires once per sending.

Also new: `stock_allocations.consumed_at`, and `stock_sync_sources`, which records each source system that completed a synchronisation of a warehouse, seeded from the completed runs kept. A synchronisation neither releases nor takes `reserved` off an allocation already taken off.
