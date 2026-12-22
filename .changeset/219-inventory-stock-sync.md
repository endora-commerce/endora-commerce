---
"@endora-commerce/mod-inventory": minor
---

An ERP can push the whole stock of a warehouse in numbered batches (`specs/219-erp-stock-sync/`): `POST /api/v1/external/inventory/stock-syncs` to start, `PUT …/{syncId}/batches/{n}` per batch, `POST …/{syncId}/complete` to apply, `GET …/{syncId}` for the status. It needs an unbound API key with the `inventory:write` scope. Nothing changes until the completion, which applies everything in one transaction and sets every product of the warehouse that the ERP left out to 0; a run that breaks off, expires (60 minutes) or is superseded changes nothing. With a `sourceSystem`, the completion also releases the allocations of orders the ERP already held at its snapshot, so they are not deducted twice. With `inventory` or `api_keys` off, the routes answer `503 MODULE_DISABLED`.

- The Inventory screen shows the last completed synchronisation (`GET /api/v1/admin/inventory/stock-syncs/latest`, `inventory:read`), and hides the section when there is none.
- A completion that changed stock writes one `stock_sync.complete` audit entry and emits `inventory.adjusted.v1` once per changed level.
- Migration `Migration20261222T140949InventoryStockSyncs` adds the `stock_syncs` and `stock_sync_items` tables.
- `InventoryReservationApplyPort.releaseForOrderItems` now locks the allocations it releases (`for update`), so a release and a synchronisation's completion cannot both release one allocation.
- The new `./test-support` subpath declares the two tables as volatile for the test harness.
