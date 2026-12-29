---
'@endora-commerce/mod-catalog': minor
---

`GET /api/v1/catalog/products?sort=-rating` lists the best rated products first, then those without a rating, newest first (#2678). The scores come from a source another module registers with the new `catalogListingRatingSourceRegistry`. Without a source, with its module off or on a channel that shows no ratings, the answer is in the default order and `capabilities.ratingOrdering` is false. The order is worked out in PostgreSQL at each request, so its cost grows with the number of rated products. No migration.
