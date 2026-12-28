---
"@endora-commerce/mod-catalog": minor
---

**Breaking.** `structuredDataJsonLd.offers` of `GET /api/v1/catalog/products/:idOrSlug` no longer has `availability`. A storefront of its own that reads it takes the availability from `GET /api/v1/storefront/inventory/stock/:id` instead: `isOutOfStock`, and `backorderEnabled` for a product that may be ordered with no stock left. The catalogue does not know the stock and said `InStock` for every product. The reference storefront adds the availability its product page shows: `InStock`, `OutOfStock` or `BackOrder`; none while the module `inventory` is off (#3572). No migration.
