---
"@endora-commerce/mod-product-feeds": minor
---

A product feed with one item per variant publishes the availability of each variant instead of the product's on all of them (#3571): a sold-out variant of a product that counts stock per variant is `out_of_stock` while another one is `in_stock`. The next run writes it.
