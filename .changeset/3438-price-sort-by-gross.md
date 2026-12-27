---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-price-lists': minor
'@endora-commerce/mod-catalog': minor
---

Price sort follows the prices the cards show (issue #3438). On a shop that shows gross prices and sells at more than one VAT rate, "lowest price first" ordered by the net prices under them, so a card with 123.00 could stand before one with 115.50. **Only such a shop sees another order.** A shop with one VAT rate, and one that shows net prices or both, keeps the order it has. The order compares the gross before rounding, so two cards with the same price can have different places.

- `GET /api/v1/catalog/products` reads `priceBasis` for `sort=price` and `sort=-price` too. **Without the parameter the order is by net prices, as it was**, so a storefront of your own changes nothing until it sends `priceBasis=displayed`. Endora's storefront sends it.
- **After the upgrade the order stays by net prices until the stored prices are rebuilt.** The rebuild starts by itself within about five minutes of the start of the backend, and needs the queue worker, as every price refresh does. It rebuilds every price profile: 84 s for 202 profiles of 50 000 products when last measured. Prices are shown throughout, and sorting and filtering work.
- The migration adds a column to `price_profile_prices` and builds an index. Only the price worker writes that table, and it waits meanwhile: 0.6 s for 550 000 rows.
- `ListingPriceOrderPort.orderByUnitPrice` can be asked with `gross`: the rate of each product type and, for a price range, the gross bounds. An implementation of your own that ignores it keeps working and orders by net prices. `CatalogProductPricingRef` has the product's `type`, optional.
