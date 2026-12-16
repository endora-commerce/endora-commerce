---
'@endora-commerce/mod-catalog': minor
---

`catalogProductReadPort.listChannelStatuses` is implemented: one statement over `product_channel_scopes` for the channel and the ids, on the caller's entity manager when `options.em` is given (`specs/202-product-visibility-rules/` R-11 — `product_visibility_rules` records a product's effective channel status at admission).
