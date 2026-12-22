---
"@endora-commerce/mod-orders": minor
---

`orderQuoteSourcePort.lockForSupersession({ quoteRequestId, tx })` takes, on the caller's transaction, the
advisory lock placement takes on a quote, and answers whether an Order names it. Placement now takes that
lock once for the sorted, distinct set of its basket's mark and every quote a line relies on, before reading
any of them. A basket relying on a `Superseded` quote is refused `410 QUOTE_VALIDITY_ENDED` with
`details.code: 'superseded'`, in placement and in the preview total.

Migration `Migration20261217T111325OrdersSourceQuoteRequestIndex` adds the partial index
`orders_source_quote_request_id_index` (`where source_quote_request_id is not null`), so the count taken
under that lock reads by index. It sets a three-second lock timeout and holds a `share` lock on `orders`
while it builds: stop every API and worker process first, and run it again after a timeout.
