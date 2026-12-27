---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-inventory': minor
---

The stock of each variant can be set in the product editor and by a stock synchronisation from an ERP.

- The *Inventory* tab of a product with variants has a section *Stock by variant*. Before the first quantity it says that the product's own quantity stops counting, and *Return to shared stock* asks for the quantities the product has now. New: `GET /api/v1/admin/inventory/products/:productId/variant-levels`.
- **An ERP that already sends the SKUs of variants.** Until now they were reported as unknown and skipped. They are used from this release on: a run that names every variant of a product with shared stock gives each variant its own stock, in every warehouse, and the quantity of the product itself then counts nowhere. A run that names only some of them changes nothing for that product. If the variants should go on sharing the stock, leave their SKUs out of the synchronisation.
- A variant that a run leaves out keeps its quantity; only a product that is left out is set to 0. Send a variant that is sold out with the quantity 0.
- The summary of a synchronisation has the new `variantStock`, which names the products and variants that need attention, and *Inventory* shows them with the last synchronisation. The own quantity of a product that counts stock per variant is no longer written.
- `inventory.adjusted.v1` for a variant changed by a synchronisation carries `cumulativeBefore`.
- Migration: `stock_sync_items.variant_id` and `stock_syncs.variant_stock`.

Issue #3558.
