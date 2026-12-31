---
"@endora-commerce/mod-orders": minor
---

Orders sent before their pieces were taken off the stock can now be previewed for settling (#3898). `pnpm run cli orders stock-settlement` selects the open allocations of orders in a sent status whose `sent_at` is not set — sent before 0.118.0, or placed straight into a sent status — takes each order to have been sent at its earliest recorded entry into a sent status, or within the window from its placement to its first completion or the 0.118.0 upgrade, and asks `inventory` what settling each allocation would do. It stores the result as a settlement in `previewed`, with one item per allocation and the totals per outcome and per product, including how much *can be ordered* rises where a reservation is freed, and prints it. It writes no stock. Only one settlement is open at a time; `--abandon` closes the open preview so that another can be prepared. It refuses while `orders.stock.consume_on_sent` is off and while `inventory` is switched off. Applying a preview comes in a later release.

Also new: the tables `order_stock_settlements` and `order_stock_settlement_items`, the audited actions `order.stock_settlement.preview` and `order.stock_settlement.abandon`, and the `./test-support` export, whose `volatileTables` names the two tables.
