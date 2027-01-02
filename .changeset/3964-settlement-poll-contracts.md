---
"@endora-commerce/contracts": minor
---

`StockSettlementSchema` changes for the stock settlement screen (#3964):

- **New optional field `lastProgressAt`.** It says when a step of the settlement last moved, or is `null` if it has not moved since 0.119.0.
- **New optional field `consumeOnSent`.** It says whether `orders.stock.consume_on_sent` is on.
- **`applied` is now `null` until the run has finished.** It used to be counted on every read during the apply.
- **`reasons` is empty while the preview is being prepared.**
- **New `StockSettlementPrepareBodySchema`.** This is the optional body of the call that prepares a preview. With `settlementId`, the call continues that preview only, and is refused if that preview is no longer the open one (#3997).

Both new fields are optional, so an answer from an older server, which sends neither, still parses.
