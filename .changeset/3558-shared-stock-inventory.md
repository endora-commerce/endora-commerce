---
'@endora-commerce/mod-inventory': minor
---

**Breaking.** The variants of a product share its stock until one of them gets a quantity of its own; from then on each variant uses only its own (#3558). Until now a variant without a row was out of stock, although the page and the lists showed the product's quantity. Three things to check in an integration:

- A quantity written for one variant, 0 included, makes every variant of the product count on its own, so send all of them. The quantity of the product itself then counts in no total.
- `PUT /api/v1/admin/inventory/levels` and the stock file refuse a variant id that is not one of the product's variants.
- The stock import stores every row it can and names the others in `errors`; until now one bad row refused the whole file. An integration that calls `inventoryStockImportPort` or `POST /api/v1/admin/import/stock` and reads `errors` as "nothing was stored" has to read `imported`.
- A product that has any variant row in `stock_levels` before the upgrade keeps counting per variant. Nothing new becomes sellable by the upgrade.

New: `POST /api/v1/admin/inventory/products/:productId/share-stock` returns a product to shared stock with the quantities it is given, and the levels list answers `stockMode`. A reservation is released on the row it was made on. The quantity of a deleted variant no longer counts. Migration: `inventory_per_variant_products`, `stock_allocations.stock_level_id` and `variant_id`, `stock_levels.retired_at`.
