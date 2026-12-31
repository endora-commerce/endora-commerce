---
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-inventory': patch
'@endora-commerce/mod-orders': patch
---

The shop's stock answer, the basket check, the placement, the feeds and the external catalogue API use one rule for a product that may be ordered below zero (issue #3884). The external catalogue API marks such a product with `backorder: true` when nothing is left; `inStock` keeps its meaning.
