---
"@endora-commerce/contracts": patch
---

`StockSettlementIdParamsSchema` now accepts any string as the settlement id (#3898). A value that is not a uuid names no settlement, so the stock settlement routes answer it with the same `404 NOT_FOUND` as a well-formed id that names nothing, not with `400 VALIDATION_FAILED` (issue #781).
