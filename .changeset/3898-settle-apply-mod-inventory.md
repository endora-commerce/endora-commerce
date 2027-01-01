---
"@endora-commerce/mod-inventory": minor
---

**Breaking.** `InventoryReservationApplyPort` has two more required methods, `settleSentBeforeUpgrade(em, { orders, plan, asOf, runKey? })` and `announceSettled(em, { settlementId, changes })` (#3898). A module that only calls the port is not affected. A class that implements it outside this package, such as an overlay's own `inventoryReservationApplyPort` or a test double, no longer compiles until it adds them. An implementation that keeps no stock answers `{ items: [], orders: [], products: [] }` and does nothing on `announceSettled`. Ruled under D-307.

`settleSentBeforeUpgrade` applies one batch of a stored settlement of sent orders, on the caller's transaction, which has locked the batch's orders first.

- **Locks.** It takes the products' stock mode shared, then the allocations by id, then the products' stock rows in the allocations' warehouses, in the order every stock writer takes them. A live sending, cancellation or stock file of the same rows waits for the batch, or the batch for it.
- **Classified again.** Under the locks it classifies the orders again and writes only what it finds. An item is applied when its allocation is still open, the rules give the stored outcome on the same rows, no count write and no synchronisation reached the row after the preview, and a consume's row still holds the pieces. Anything else is left as it is and answered `changed_since_preview`, or `skipped` when the allocation is no longer open.
- **Writes.** A consume takes on hand and reserved, both clamped at 0. A free takes reserved only. Both end the allocation. It emits no event.
- **Answer.** Per item its state and what was found; per order its allocations still open, those left to a stock run not counted; per product its figures before and after the batch.

`announceSettled` sends one low-stock digest for a finished settlement, naming the products it took to their threshold or below. Its message id is `inventory.low-stock-digest:<settlementId>`, so a second call sends nothing new. A product whose on hand did not fall is left out, so a settlement that only freed reservations sends none.

`classifySentBeforeUpgrade` takes an optional `runKey`. The stock files and imports of the audit log are read once per key, and then only from the newest entry on, so a settlement's batches no longer read the whole history each. A file written during the run is still seen by the next batch.

New published types: `SentStockSettlementPlanItem`, `SentStockSettlementApplied`, `SentStockSettlementApplyAnswer`, `SentStockSettlementChange` and `SentStockSettlementRunKey`.
