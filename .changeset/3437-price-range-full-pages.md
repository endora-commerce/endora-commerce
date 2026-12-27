---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-price-lists': minor
'@endora-commerce/mod-catalog': minor
---

**Breaking.** `pricingService` gains the required method `productPricedWithinCondition` (`ListingPriceRangePort`). An overlay that binds, fakes or wraps the whole pricing service in a class of its own no longer compiles until it has the method; one that wraps it with a spread or a proxy keeps it, and a caller needs no change. An implementation that has no stored prices answers `null`, which keeps the old walk.

A product listing under a price range answers full pages (issue #3437). It used to walk the newest products and drop those out of range, so a narrow range gave empty pages that said more follow. It now finds the matching products from the stored prices, and a range nothing matches says so on the first request.

- `GET /api/v1/catalog/product-count` and `GET /api/v1/catalog/filters` read `minPrice` and `maxPrice` as the listing does, over the caller's own prices. They used to ignore both, so **facet counts sent with a price range are now smaller**, and match the list. Both refuse a range on a page that hides prices (`400 PRICE_ORDERING_UNAVAILABLE`) and one whose minimum is above its maximum (`400 PRICE_RANGE_INVALID`).
- While a buyer's prices are not stored yet, right after the first visit to a new channel, currency or price book, the listing is walked as before, the total is `null` and the facet counts leave the range out.
- Stored prices are renewed within a minute or so of a change. Until then a product whose price has just moved into the range can be missing, and the total can differ from the list. When very many prices have just moved out, a page can hold no card and still name a next one.
