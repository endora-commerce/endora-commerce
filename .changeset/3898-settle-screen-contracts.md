---
"@endora-commerce/contracts": minor
---

Schemas for the admin screen that settles the stock of orders sent before the 0.118.0 upgrade (#3898): `StockSettlementSchema` (status, totals per outcome and per product, what was applied, progress per state, reasons), `StockSettlementItemSchema` and its query `StockSettlementItemsQuerySchema` (outcome, reason, state, cursor), `StockSettlementConfirmBodySchema` and the response envelopes. `ERROR_CODES` gains `STOCK_SETTLEMENT_CONSUME_ON_SENT_OFF`, `STOCK_SETTLEMENT_OPEN`, `STOCK_SETTLEMENT_NOT_PREVIEWED` `STOCK_SETTLEMENT_QUEUE_UNAVAILABLE` and `STOCK_SETTLEMENT_SCOPE_REFUSED`. `SettingNoticeSchema` gains an optional `href`, an admin path the notice leads to.
