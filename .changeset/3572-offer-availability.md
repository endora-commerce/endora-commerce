---
"@endora-commerce/mod-catalog": minor
---

The structured data of a product no longer says `InStock` for every product. `structuredDataJsonLd.offers` of `GET /api/v1/catalog/products/:idOrSlug` names no `availability` any more, because the catalogue does not know the stock. The reference storefront adds the availability its product page shows: `InStock`, `OutOfStock`, or `BackOrder`; none while the module `inventory` is off (#3572). A storefront of its own takes it from `GET /api/v1/storefront/inventory/stock/:id`. No migration.
