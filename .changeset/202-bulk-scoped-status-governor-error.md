---
"@endora-commerce/mod-catalog": patch
---

`@endora-commerce/mod-catalog`'s bulk product update no longer lets the governed-channel check of a channel status edit (`specs/202-product-visibility-rules/` FR-059) abort the whole inline request or queued run when the sales-channel governor cannot answer: that product fails as `validation_failed` and nothing of it is written, as the global status path already answers the same failure; the other products of the run are written.
