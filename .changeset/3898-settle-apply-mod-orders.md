---
"@endora-commerce/mod-orders": minor
---

A stored stock settlement of sent orders can now be applied (#3898). `pnpm run cli orders stock-settlement --apply --settlement=<id>` executes that preview and nothing else, then prints what it wrote. It cannot be undone, so read the preview first.

**What it writes.** For each batch it reads the orders, the systems that confirmed them and when they were sent after locking them, then asks `inventory` again, under the locks, and writes what it finds at that moment, not what the preview stored. An item whose order was cancelled or moved out of a sent status, or whose row was counted or synchronised since the preview, is left as it is and marked `changed_since_preview`. The same goes for a consume whose row now holds too few pieces. For each order it settles it records a completed `stock.consume` follow-up of origin `repair`, with the lines taken and the settlement's id, so the cancel dialog lists them. It sets `sent_at` once the order holds no open allocation but those left to a stock run, and never overwrites one already set.

**What it reports.** The result and the stored totals hold what was written per outcome, what changed since the preview, what was no longer open, and the change per product. Where the result differs from the preview, they hold the difference per outcome and say so.

**How it runs.** It runs in batches of up to 200 orders or 2,000 items, each in one transaction. A batch that fails rolls back whole and records its error. Running the command again carries on, and never takes anything twice. On a finished settlement it changes nothing.

**When it refuses or pauses.** It refuses while `orders.stock.consume_on_sent` is off and while `inventory` is switched off. If either turns off during a run, it pauses before the next batch.

**At the finish.** One low-stock digest for the products the settlement took to their threshold, and none on a rerun. Whoever waits for a product that a freed reservation made orderable again is told once, as after a cancellation.

The preview now ends with a reminder: goods that came back and were not entered into stock have to be entered by hand after the settling.

Also new:

- the queue `orders.stock_settlement`, with a consumer of concurrency 1 in processes that run workers, for the admin screen to start an apply;
- the audited action `order.stock_settlement.apply`, at the start and at the finish of an apply.
