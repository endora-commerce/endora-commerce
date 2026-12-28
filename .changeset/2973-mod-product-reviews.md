---
"@endora-commerce/mod-product-reviews": minor
---

New public route `GET /api/v1/product-reviews/listing` answers whether product lists on the request's sales channel show averages: `listingStars` is true only while the channel offers reviews and **Average on product lists** is on. A storefront that reads false need not ask `GET /api/v1/product-reviews/summaries`; its HTTP caching is that of the other public reads, and a change of either setting drops the storefront tag `product_reviews:all` as before (#2973).
