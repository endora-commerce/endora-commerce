---
'@endora-commerce/mod-inventory': patch
---

`PATCH /api/v1/admin/inventory/thresholds` now writes the global and per-product low-stock
thresholds as the `low_stock_threshold.update` Command on the Command Bus (issue #1973). The
write and its single audit entry commit together, a refused write leaves neither, and command
hooks see the write. The audit entry is unchanged: same action, `objectType`
`low_stock_threshold`, `objectId` `global`, no `stateBefore`, and `stateAfter`
`{ global?, perProductCount? }`. A category-only patch still records no entry here; `catalog`
audits it as `category.inventory_thresholds.set`.
