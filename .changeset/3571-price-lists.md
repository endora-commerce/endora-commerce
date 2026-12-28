---
"@endora-commerce/mod-price-lists": minor
---

`namedListPrices` of `pricingService` accepts an optional `variantIds` and then also answers, by variant id, what the book charges for those variants (#3571). Without it the answer is as before. An overlay that decorates `pricingService` and builds its own answer to `namedListPrices` has to answer for `variantIds` too, or a feed pinned to a book leaves the variants out; one that passes the input on needs no change.
