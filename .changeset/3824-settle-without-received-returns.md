---
'@endora-commerce/mod-returns': minor
---

A consumer's withdrawal for which no goods are expected is settled straight from *Authorized*, without being set to *Received* (#3824). It holds in a workflow the shop changed: the settlement needs no edge from *Authorized* to *Resolved* for such a case, while a plain status change still follows the workflow. *Goods are coming back* closes the way until the goods are received; a case that waits for goods, a complaint and an ordinary return are refused as before.

- The case page offers the settlement on *Authorized* for such a case, so its list, its history and its e-mails never say *Received*.
- Goods received on an inbound shipment after the settlement are recorded, and the settled case keeps its status, instead of the receipt answering `409`.
- Replacing the workflow is no longer refused for such a case while its settlement is unfinished.
- The guide on consumer withdrawals leaves out the step, in English and Polish.
