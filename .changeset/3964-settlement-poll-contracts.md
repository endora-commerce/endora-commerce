---
"@endora-commerce/contracts": minor
---

`StockSettlementSchema` changes for the stock settlement screen (#3964):

- **New required field `lastProgressAt`.** It says when a step of the settlement last moved, or is `null` if it has not moved since 0.119.0.
- **New optional field `consumeOnSent`.** It says whether `orders.stock.consume_on_sent` is on.
- **`applied` is now set only at the finish.** It is `null` until the settlement is `finished`, where it used to be counted on every read during the apply.
- **`reasons` is empty while the preview is being prepared.**

Code that only parses a response is not affected. Code that builds a `StockSettlement` by hand must set `lastProgressAt`.
