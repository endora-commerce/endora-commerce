---
"@endora-commerce/mod-orders": minor
---

The stock settlement screen no longer counts the settlement's items on every read (#3964). Reads every two seconds during a run now cost one row.

- **Reads.** Each batch keeps the progress on the settlement's row: the new columns `items_total`, `items_done`, `items_changed`, `items_skipped` and `last_progress_at`, added by `Migration20270101T151126OrdersStockSettlementProgress`, which counts existing settlements once. The reasons are counted when the preview finishes and after a confirmation. What the apply wrote is counted once, at the finish, so `applied` is now `null` until the run has finished. A read of a settlement counts no items.
- **Old workers.** A worker from the old version that kept writing batches after the upgrade would leave the counters behind, and the upgrade procedure stops every old process before the migrations run.
- **Stall notice.** If preparing or applying stands still for about a minute, the screen says the settlement is slow or has stopped and that the queue workers should be checked. It offers **Continue preparing** or **Continue applying**, which queue the job again. The preview's totals and the apply's finish write nothing while they run, so a moment is recorded just before each, and a long one is not taken for a stop. Starting again while the first run is only slow takes nothing twice. The announcement is made once, as a warning, and leaves the header once the run moves again.
- **Failed reads.** While the screen cannot read the settlement again, it says so and keeps the figures it last read, instead of reporting a stall. If Inventory is off, it says that instead.
- **Switched off.** While `orders.stock.consume_on_sent` is off, the screen says so, with no button. The button appears as soon as the setting is back on. With `inventory` off, the screen names the module instead of showing its id.
- **Earlier failure.** A new run of a failed apply clears the failure it recorded when the run starts, before its first batch. A start whose job could not be queued keeps the failure on screen.
- **Continue preparing continues that preview only.** The page sends the id of the preview on screen. If someone abandoned it or it finished meanwhile, the server opens no new settlement, and the page reads the settlement again. A first start still opens a new one (#3997).
- **Clearing compares first.** A run clears a recorded failure only while it still equals the value the run read, so a failure recorded since by a run still alive is kept.
- **A run that finishes meanwhile.** If *Continue* meets a run that has just finished, the screen reads the settlement again instead of showing an error. A first start still shows the error.
- **Listed tab.** While the settlement is still applying, it no longer says the unconfirmed lines were left as they were.
