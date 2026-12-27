---
'@endora-commerce/mod-search': patch
'@endora-commerce/mod-comparisons': patch
'@endora-commerce/mod-carts': patch
'@endora-commerce/mod-catalog': patch
---

A search suggestion and a product of a comparison now carry `vatRate`, so a store that shows gross prices
shows them gross there too, and in the comparison PDF. An up-sell of the basket carries its price instead
of none. A product page reads the buyer's tax profile once instead of up to three times (issue #3195).
