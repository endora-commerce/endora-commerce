---
"@endora-commerce/mod-inventory": minor
"@endora-commerce/admin-shell": minor
"@endora-commerce/mod-i18n": patch
---

One rule decides whether a product is low on stock, for the stock list, its filter and count, the *Low stock* screen and the e-mails. The e-mails and the screen now also read the thresholds per warehouse and the default threshold of a warehouse, and the shared threshold of a product with a threshold per warehouse counts nowhere any more. For such a product the **Low stock alert** and the digest name each warehouse that fell to its threshold, with its quantity and threshold; a template you edited can use the new `warehouseList`. After the upgrade a product that is low already sends nothing until it has been above its threshold.

`GET /api/v1/admin/inventory/low-stock` answers `lowStockThresholdMode` and `warehouses` for each product, and `lowStockThreshold` is `null` for a product with a threshold per warehouse.

The stock figures on the panel's home page may be up to a minute old: both reads go through the whole stock, which takes seconds in a large catalogue. They ask `GET /api/v1/admin/inventory` and `…/low-stock` with the new `recent=true`, the second also with `limit`; without them both answer as before.
