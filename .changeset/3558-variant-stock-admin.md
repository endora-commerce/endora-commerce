---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-inventory': minor
---

**Breaking.** The stock of each variant can be set in the product editor and by a stock synchronisation from an ERP, so the SKUs of variants that an ERP already sends are used from this release on.

- **An ERP that already sends the SKUs of variants.** Until now they were reported as unknown and skipped. A run that names every variant of a product with shared stock now gives each variant its own stock, in every warehouse, and the quantity of the product itself then counts nowhere. It does so only when no other warehouse has stock of the product. Otherwise, and when the run names only some of the variants, the product goes on sharing its stock and has the sum of the variants named, or the quantity sent under its own SKU. If the variants should go on sharing the stock, leave their SKUs out of the synchronisation.
- **Products that count stock per variant.** The own quantity of such a product is no longer written. A quantity above 0 sent only for the product is not used and is reported. When the run leaves the product out, or sends it with 0, all its variants are set to 0 in that warehouse; before, they kept their quantity. A variant that is left out while others of its product are named is set to 0 as well.
- The summary of a synchronisation has the new `variantStock`, which names the products and variants that need attention. *Inventory* shows them with the last synchronisation, and the new transactional e-mail `stock_sync_variants` tells the recipient of the low-stock alerts, and again when there is a SKU the run before did not report.
- The *Inventory* tab of a product with variants has a section *Stock by variant*. *Give each variant its own stock* takes the quantities of all variants and writes them in one go, and *Return to shared stock* asks for the quantities the product has now. New: `GET /api/v1/admin/inventory/products/:productId/variant-levels` and `POST /api/v1/admin/inventory/products/:productId/split-stock`, with the event `inventory.product_stock_split.v1`.
- `PUT /api/v1/admin/inventory/levels` takes an optional `expectedStockMode` and answers `409 STOCK_MODE_CHANGED` when the product counts its stock another way by now.
- `split-stock` answers `409 STOCK_VARIANTS_CHANGED` and changes nothing when a variant of the product was created or deleted while the request was on its way.
- The product editor asks about quantities typed on the *Inventory* tab and not applied before the product is left, and keeps them when the tab is switched.
- `inventory.adjusted.v1` for a variant changed by a synchronisation carries `cumulativeBefore`.
- Migration: `stock_sync_items.variant_id` and `stock_syncs.variant_stock`.

Issue #3558.
