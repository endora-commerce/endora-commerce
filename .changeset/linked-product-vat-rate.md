---
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-carts': patch
---

A related or up-sell product, a line of a set and an up-sell of the basket now carry `vatRate`, the VAT
rate the buyer is charged for that product. On a store that shows gross prices only, their tiles on the
product page show the gross price instead of the net one (issue #3164).
