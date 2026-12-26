---
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-import-export': patch
'@endora-commerce/mod-search': patch
'@endora-commerce/mod-seo': patch
'@endora-commerce/mod-price-lists': patch
'@endora-commerce/mod-url-redirects': patch
---

A categories import now announces `category.created.v1` once for each category it creates, as the admin panel does. When two category changes are saved at the same moment, each save is answered only once its own prices are marked and its cached pages are dropped.
