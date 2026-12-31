---
"@endora-commerce/mod-inventory": minor
---

**Breaking.** `InventoryReservationApplyPort` has two new required methods, `classifySentBeforeUpgrade(em, { orders })` and `totalSentBeforeUpgrade(em, { moves })` (#3898). A module that only calls the port is not affected. A class that implements it outside this package, such as an overlay's own `inventoryReservationApplyPort` or a test double, no longer compiles until it adds them. An implementation that keeps no stock answers `{ items: [] }` and `{ shortLevelIds: [], products: [] }`. Ruled under D-307.

`classifySentBeforeUpgrade` classifies the open allocations of orders sent without their pieces being taken off the stock, by what the stock has been told since each order was sent:

- **Left to the run.** An allocation is left to the stock synchronisation of a system that confirmed the order.
- **Listed after a count.** It is listed when a quantity was written by hand, by a stock file or by a stock import after the order could have been sent and after the warehouse's last completed synchronisation. For a variant's row of a product counted per variant, it is listed whatever the synchronisation did, because a run that names only the product's own SKU leaves such a row alone.
- **After a later synchronisation.** When the warehouse's last synchronisation completed after the sending, the reservation is freed only if the run read the stock after the pieces left. For such a variant's row this is listed instead, with the new reason `run_may_have_left_row`. A run that read the stock before the sending gives a consume, and one that read it during the window gives a listing.
- **Nothing since.** With nothing written since, it is consumed, or listed when the order may have been sent before stock files were recorded.
- **Missing row.** A consume whose counted row is missing is listed.

Each item answers its outcome and reason, and the two `stock_levels` rows it takes from: `countedLevelId` and `reservedLevelId`.

`totalSentBeforeUpgrade` takes a settlement's classified allocations, summed per product, row pair and outcome. It answers which counted rows hold fewer pieces than their consumes take (`shortLevelIds`; those consumes are listed). It also answers what on hand, reserved and what can be ordered would become per product. Both methods read only and take no lock, and the count history is read through the kernel's audit log.

New published types: `SentStockSettlementOrder`, `SentStockSettlementItem`, `SentStockSettlementMove`, `SentStockSettlementTotal`, `SentStockSettlementProduct`, `SentStockSettlementOutcome`, `SentStockSettlementReason` (marked `@extensible`: show an unknown reason as listed) and `SentStockSettlementState`.
