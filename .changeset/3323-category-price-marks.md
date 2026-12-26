---
'@endora-commerce/mod-price-lists': patch
---

Saving a category with many products no longer waits while each of them is marked for every price profile: a category's name, parent, order and visibility change no price. Only products assigned to two categories with different price display modes, one of them "no price", are still worked out again.
