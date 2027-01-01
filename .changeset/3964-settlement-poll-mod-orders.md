---
"@endora-commerce/mod-orders": minor
---

The stock settlement screen no longer counts the settlement's items on every read (#3964). Reads every two seconds during a run now cost one row.

- **Reads.** Each batch keeps the progress on the settlement's row: the new columns `items_total`, `items_done`, `items_changed`, `items_skipped` and `last_progress_at`, added by `Migration20270101T151126OrdersStockSettlementProgress`, which counts existing settlements once. The reasons are counted when the preview finishes and after a confirmation. What the apply wrote is counted once, at the finish. A read of a settlement counts no items.
- **Stall notice.** If preparing or applying stands still for about 20 seconds, the screen says that nothing has been written for a while and that the queue workers should be checked. It offers **Continue preparing** or **Continue applying**, which queue the job again. Starting again while the first run is only slow takes nothing twice. The announcement is made once, not on every read.
- **Switched off.** While `orders.stock.consume_on_sent` is off, the screen says so, with no button. With `inventory` off, it names the module instead of showing its id.
- **Earlier failure.** Starting a failed apply again clears the failure it recorded, so the old warning no longer stays on screen.
- **Listed tab.** While the settlement is still applying, it no longer says the unconfirmed lines were left as they were.
- `OrderStockSettlementReadDeps` has a new required member, `consumeOnSent`.
