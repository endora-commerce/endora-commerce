---
"@endora-commerce/mod-inventory": minor
---

An ERP can push the whole stock of a warehouse in numbered batches (`specs/219-erp-stock-sync/`): `POST /api/v1/external/inventory/stock-syncs` to start, `PUT …/{syncId}/batches/{n}` per batch, `POST …/{syncId}/complete` to apply, `GET …/{syncId}` for the status. It needs an unbound API key with the `inventory:write` scope. Nothing changes until the completion, which applies everything in one transaction and sets every product of the warehouse that the ERP left out to 0; a run that breaks off, expires (60 minutes) or is superseded changes nothing. With a `sourceSystem`, the completion also releases the allocations of orders the ERP already held at its snapshot, so they are not deducted twice. With `inventory` or `api_keys` off, the routes answer `503 MODULE_DISABLED`.

- The Inventory screen shows the last completed synchronisation (`GET /api/v1/admin/inventory/stock-syncs/latest`, `inventory:read`), and hides the section when there is none.
- A completion that changed stock writes one `stock_sync.complete` audit entry and emits `inventory.adjusted.v1` once per changed level.
- Migration `Migration20261222T140949InventoryStockSyncs` adds the `stock_syncs` and `stock_sync_items` tables.
- **BREAKING:** `InventoryReservationApplyPort.releaseForOrderItems(em, …)` now requires `em` to be inside an open transaction (`em.transactional(…)`): it reads the allocations and the stock rows it decrements `for update`, and MikroORM refuses a pessimistic lock outside a transaction. The only caller in this repository, `orders`' allocation release, already opens one; a caller of its own that passed a bare `EntityManager` must wrap the call. The allocations are locked ascending by id and the stock rows ascending by (product, variant, warehouse) — the order a synchronisation's completion and an order placement take them in — and the decrement is from the locked row, so a release, a completion and a placement neither release one allocation twice nor overwrite each other's `reserved`. Ruled under D-307.
- `inventory.adjusted.v1` after a completion is dispatched after the commit with at most four dispatches in flight, and the completion's answer does not wait for it.
- The new `./test-support` subpath declares the two tables as volatile for the test harness.
