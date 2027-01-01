---
"@endora-commerce/mod-orders": patch
---

The stock settlement routes now answer an unknown settlement id, or a value that is not a uuid, with `404 NOT_FOUND` before anything else about it (#3898). `POST /api/v1/admin/orders/stock-settlement/:id/apply` used to answer `503 STOCK_SETTLEMENT_QUEUE_UNAVAILABLE` for such an id where no queue runs. An apply now refuses a settlement in a state no apply starts from with `409 STOCK_SETTLEMENT_NOT_PREVIEWED`, and only then asks whether a queue runs. A confirm answers an unknown id with its 404 while `orders.stock.consume_on_sent` is off, too.
