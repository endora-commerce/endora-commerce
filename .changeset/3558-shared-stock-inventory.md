---
'@endora-commerce/mod-inventory': minor
---

**Breaking.** The variants of a product share its stock until one of them gets a quantity of its own; from then on each variant uses only its own (#3558). Until now a variant without a row was out of stock, although the page and the lists showed the product's quantity. **First, `errors` of `inventoryStockImportPort` no longer means that nothing was stored.** The call stores every row it can and names the others; until now one bad row refused the whole call. A caller that repeated or gave up on any error has to read `imported`, and to correct and send only the rows named in `errors`. The same holds for `POST /api/v1/admin/import/stock`. A large call is stored in several transactions, a product always whole. If the database fails part-way, what is stored stays, `errors` names every row that may not be, and sending the same file again is safe: quantities are absolute, so a row that is stored already changes nothing. After a call that fails outright, send the file again too.

More to check in an integration:

- A quantity written for one variant, 0 included, makes every variant of the product count on its own, so send all of them. The quantity of the product itself then counts in no total.
- `PUT /api/v1/admin/inventory/levels` and the stock file refuse a variant id that is not one of the product's variants.
- A product that has a variant row in `stock_levels` before the upgrade keeps counting per variant, unless a backorder made every one of its variant rows. The migration prints how many products count per variant and have a quantity of their own left.

New: `POST /api/v1/admin/inventory/products/:productId/share-stock` returns a product to shared stock with the quantities it is given, and the levels list answers `stockMode`. A reservation is released on the row it was made on. The quantity of a deleted variant no longer counts, and an order line without a variant finds no stock on a product that counts per variant. `inventory.adjusted.v1` carries `cumulativeBefore` when the write made the product count per variant, and is then sent also for a quantity of 0. Migration: `inventory_per_variant_products`, `stock_allocations.stock_level_id` and `variant_id`, `stock_levels.retired_at`.
