---
'@endora-commerce/mod-catalog': patch
'@endora-commerce/contracts': patch
---

Listings link a renamed product's new address at once. A change of a product's URL key now drops the
storefront's cached listings; before, the first visitor after the change still got the old address,
however long ago it was made. An import that renames many products drops them at most once in 30
seconds, and once after its end.
