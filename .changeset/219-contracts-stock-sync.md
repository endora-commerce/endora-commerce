---
"@endora-commerce/contracts": minor
---

**BREAKING:** `OrderExternalReferencePort` gains a required method, `listItemsSyncedBy(system: string, orderItemIds: readonly string[], notAfter: Date): Promise<OrderItemSyncedReference[]>`. A caller of the port is unaffected; a class that implements the port outside `@endora-commerce/mod-orders` — an overlay's or a test double's — no longer compiles until it adds the method. An implementation that keeps no external references answers `[]`. Ruled under D-307.

Full stock synchronisation pushed by an ERP (`specs/219-erp-stock-sync/`).

- New schemas in the inventory contracts: `startStockSyncRequestSchema`, `stockSyncItemSchema`, `stockSyncBatchRequestSchema`, `completeStockSyncRequestSchema`, `stockSyncStatusSchema`, `stockSyncStartedSchema`, `stockSyncBatchResultSchema`, `stockSyncCountsSchema`, `stockSyncSummarySchema` and `latestStockSyncResponseSchema`, with their inferred types, and the limits `STOCK_SYNC_MAX_ITEMS_PER_BATCH`, `STOCK_SYNC_MAX_BATCHES`, `STOCK_SYNC_TTL_MINUTES`, `STOCK_SYNC_SNAPSHOT_FUTURE_TOLERANCE_MINUTES`, `STOCK_SYNC_RETENTION_DAYS` and `STOCK_SYNC_UNKNOWN_SKUS_LISTED_MAX`.
- `ERROR_CODES` gains `STOCK_SYNC_NOT_FOUND`, `STOCK_SYNC_NOT_OPEN`, `STOCK_SYNC_INCOMPLETE`, `STOCK_SYNC_EMPTY`, `STOCK_SYNC_DUPLICATE_SKU` and `STOCK_SYNC_SNAPSHOT_INVALID`.
- `apiKeyScopeSchema` gains `inventory:write`, grantable to unbound keys only.
- `OrderExternalReferencePort` gains `listItemsSyncedBy(system, orderItemIds, notAfter)`, answering `OrderItemSyncedReference[]` (`{ orderItemId, orderId, productId, variantId }`) for the order lines whose order has a `synced` reference from `system` recorded at or before `notAfter` (see the breaking note above).
