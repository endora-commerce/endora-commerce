---
'@endora-commerce/contracts': minor
---

`productListSortSchema` accepts `-rating`, the best rated products first, and the capabilities of `GET /api/v1/catalog/products` may say `ratingOrdering`, whether the listing offers that order (#2678). An own storefront that shows the order as a choice reads `ratingOrdering`; an exhaustive `switch` over `ProductListSort` needs the new value. New `CatalogListingRatingSourceRegistryPort`, `ListingRatingSource` and `ListingRatedProducts`: a module that owns ratings registers where the order's scores come from.
