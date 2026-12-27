---
'@endora-commerce/contracts': minor
---

`OrderTransferDetailsPort.forOrder` takes an optional second argument, `{ placed: true }`: the order has just been placed, so its proforma is issued first where the shop does so by itself (issue #3448). New: `proformaMissingDataSchema` and `proformaOnOrderResponseSchema`.
