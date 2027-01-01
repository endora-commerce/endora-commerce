---
"@endora-commerce/mod-orders": minor
---

Orders sent before their pieces were taken off the stock can now be previewed for settling (#3898). `pnpm run cli orders stock-settlement` prepares the preview, stores it and prints it. It writes no stock.

**What it selects.** The selection is per allocation: every open allocation of an order in a sent status. That covers orders sent before 0.118.0, orders sent while `orders.stock.consume_on_sent` was off, and orders placed straight into a sent status. A partly consumed order is selected for its open lines only. An order whose consume is still owed is not selected.

**When it takes each order to have been sent.**

- An order sent once is dated by its `sent_at`.
- Where `sent_at` is not set, it is dated by its recorded entry into a sent status.
- With no such entry, the sending is a window from the placement to the first completion or the 0.118.0 upgrade.
- An order moved back out of a sent status and sent again gets a window from its first sending to its last.

**What it stores.** It asks `inventory` what settling each allocation would do, and stores the answer as a settlement in `previewed`. The settlement holds one item per allocation, and totals per outcome and per product, including how much *can be ordered* rises where a reservation is freed.

**How it runs.** The preview is built in batches of up to 200 orders or 2,000 order lines. A preview that broke off is carried on by running the command again, and two runs at once share one preview. Only one settlement is open at a time. `--abandon` closes the open preview, whether it is finished or broken off, so that another can be prepared.

**When it refuses.** It refuses while `orders.stock.consume_on_sent` is off and while `inventory` is switched off. Applying a preview comes in a later release.

Also new:

- the tables `order_stock_settlements` and `order_stock_settlement_items`;
- the audited actions `order.stock_settlement.preview` and `order.stock_settlement.abandon`;
- the `./test-support` export, whose `volatileTables` names the two tables.
