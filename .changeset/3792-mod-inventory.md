---
'@endora-commerce/mod-inventory': minor
---

**Breaking.** `inventoryStockImportPort.importStockLevels` and the warehouse file of `POST /api/v1/admin/inventory/import` no longer store a row that changes no stock where it counts (#3792). What now fails, and what to send instead:

- `importStockLevels`: two rows of one call for the same product, variant and warehouse are both refused, with `code` `repeated_stock_row`, or `repeated_stock_row_no_warehouse` when neither names a warehouse. Until now the later row replaced the earlier one. Send one row per level.
- `importStockLevels`: a row whose `warehouseCode` names a switched-off warehouse is accepted, and writes nothing, when its `onHand` is the quantity stored there (0 when none is, and no level is made); any other quantity is refused (`inactive_warehouse`). Switch the warehouse on before changing its stock. An unknown code keeps its refusal and now carries `code` `unknown_warehouse`.
- Both: a row without a variant for a product that counts stock per variant is refused (`code` `stock_kept_per_variant` on the port; `reason` `stock_kept_per_variant` in the warehouse file, in a dry run too). It used to be stored on the product's own row and reported as applied, while that row counts in no total. Send each variant's quantity, through the port with `variantId`, or in the product editor.

A call that changes no quantity, makes no level and switches no product to stock per variant no longer records an entry in the audit log; as before, it sends no low-stock or back-in-stock message.
