---
'@endora-commerce/mod-price-lists': minor
'@endora-commerce/contracts': patch
---

Saving a category with many products no longer waits while each of them is marked for every price profile: a category's name, parent, order and visibility change no price. Only products assigned to two categories with different price display modes, one of them "no price", are still worked out again; a shop with more than 200 display modes set on categories keeps the old behaviour. `price_lists.catalogue_prices_changed` no longer announces a changed category; listen to `category.updated.v1` for that.
