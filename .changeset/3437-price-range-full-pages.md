---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-price-lists': minor
'@endora-commerce/mod-catalog': minor
---

A product listing under a price range answers full pages (issue #3437). It used to walk the newest products and drop those out of range, so a narrow range gave empty pages that said more follow. It now finds the matching products from the stored prices, and a range nothing matches says so on the first request.

- `GET /api/v1/catalog/product-count` and `GET /api/v1/catalog/filters` read `minPrice` and `maxPrice` as the listing does, over the caller's own prices. They used to ignore both, so **facet counts sent with a price range are now smaller**, and match the list. Both refuse a range on a page that hides prices (`400 PRICE_ORDERING_UNAVAILABLE`) and one whose minimum is above its maximum (`400 PRICE_RANGE_INVALID`).
- `pricingService` gains `ListingPriceRangePort.productIdsPricedWithinSubquery`. An overlay that binds a pricing service of its own has to answer it; `null` keeps the old walk.
- While a buyer's prices are not stored yet, right after the first visit to a new channel, currency or price book, the listing is walked as before, the total is `null` and the facet counts leave the range out.
