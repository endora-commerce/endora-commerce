---
'@endora-commerce/mod-url-redirects': patch
---

The storefront's redirect lookup never answers sooner than its fixed minimum time: a timer that fires a fraction of a millisecond early is waited out.
