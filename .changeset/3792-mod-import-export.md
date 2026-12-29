---
'@endora-commerce/mod-import-export': minor
---

**Breaking.** The `stock` file names each row's warehouse, and a stock file read back changes nothing (#3792). The export has a fifth column, `warehouse_code`, with the code of the row's warehouse, the default warehouse's included; it is the last column, so the first four keep their positions. The import reads it when the file has it.

What now fails, and how to repair the file:

- **Two rows for the same product and variant in a file without `warehouse_code`** are both refused (`repeated_stock_row_no_warehouse`). Until now the later row replaced the earlier one, so reading back an export of a product kept in two warehouses moved stock into the default warehouse. Add a `warehouse_code` column naming each row's warehouse, or keep one row per product and variant. A file with the column refuses two rows for the same product, variant and warehouse (`repeated_stock_row`).
- **A `warehouse_code` column was ignored until now**, and every row went to the default warehouse. It is now read: a code no warehouse has is refused (`unknown_warehouse`). A row for a switched-off warehouse is accepted, and changes nothing, when its quantity is the one stored there, 0 where no stock is stored; any other quantity is refused (`inactive_warehouse`), so switch the warehouse on before changing its stock. An empty cell still means the default warehouse.
- **A row without `variant_id` for a product that counts stock per variant** is refused (`stock_kept_per_variant`). It used to be reported as imported while it counted in no total. Give each variant's quantity instead.

A file without `warehouse_code` keeps its meaning: every row goes to the default warehouse. That holds for an export made before this release too: export the stock again before the first stock import after the upgrade. Each refused row is listed by its row number with its `code`, and the other rows are stored. A file read back that changes no quantity records no entry in the audit log and sends no low-stock or back-in-stock message.
