---
"@endora-commerce/mod-inventory": minor
---

The prompt assistant's `inventory.set_stock_level` tool requires `inventory:write` (it required `catalog:write`), and `inventory.search_warehouses` requires `inventory:read` (it required `catalog:read`) — the codes the inventory routes enforce. A role that used the stock tool through `catalog:write` alone needs `inventory:write`.
