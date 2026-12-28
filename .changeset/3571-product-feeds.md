---
"@endora-commerce/mod-product-feeds": minor
---

A product feed with one item per variant publishes the price of each variant, the one its product page shows, instead of the product's price on all of them (#3571). This holds for a feed priced as anyone on the channel and for a feed pinned to a price book. A variant without a price is left out with `missing_price`; a product without a price of its own is listed through its priced variants. No migration: the next run writes the new prices.
