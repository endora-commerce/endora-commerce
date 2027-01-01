# Contract: `/api/v1/external/inventory/stock-syncs`

`Authorization: Bearer sk_live_…`, unbound key, scope `inventory:write`. JSON. Every answer carries
`Cache-Control: private, no-store`. Success bodies are `{ "data": … }`, errors the platform envelope
`{ "error": { code, message, details, requestId } }`. `message` is a sentence for a person, in the
language `Accept-Language` asks for where one exists (English otherwise); integrate on `code` and
`details`, never on `message`.

The Zod schemas are `packages/contracts/src/inventory.ts` (`startStockSyncRequestSchema`,
`stockSyncBatchRequestSchema`, `completeStockSyncRequestSchema`, `stockSyncStartedSchema`,
`stockSyncBatchResultSchema`, `stockSyncSummarySchema`, `latestStockSyncResponseSchema`).

Every route answers:

- `401 UNAUTHORIZED` — no key, or an invalid, revoked or expired one;
- `403 API_KEY_OUT_OF_SCOPE` — a key without `inventory:write`;
- `503 MODULE_DISABLED` — `inventory` or `api_keys` switched off;
- `400 VALIDATION_FAILED` — a body or path that does not parse; `details` is `[{ path, issue }]`.

## 1. Start — `POST /api/v1/external/inventory/stock-syncs`

| Field | Type | |
| --- | --- | --- |
| `snapshotAt` | ISO 8601 date-time with offset | required; when the ERP **read** the stock, not when it sends it |
| `warehouseCode` | string, 1–64 | optional; the Default warehouse (`default`) when absent |
| `sourceSystem` | system key: `^[a-z][a-z0-9_.-]*$`, at most 64 | optional; enables FR-016. The same key the integration handing orders to the ERP records order references under |

`201` →

```json
{ "data": {
  "syncId": "uuid", "status": "open", "snapshotAt": "ISO", "warehouseCode": "default",
  "sourceSystem": "erp" | null, "expiresAt": "ISO", "maxItemsPerBatch": 1000, "maxBatches": 1000
} }
```

Starting supersedes the open session of the same warehouse (it answers `409 STOCK_SYNC_NOT_OPEN`,
`details.status: "superseded"`, from then on). A session not completed by `expiresAt` (60 minutes
after its start) expires.

Refusals:

- `404 WAREHOUSE_NOT_FOUND` — no warehouse with that code;
- `422 STOCK_SYNC_SNAPSHOT_INVALID` — `snapshotAt` more than 5 minutes in the future (no `details`),
  or not later than the last completed session of that warehouse (`details.lastSnapshotAt`, ISO).

## 2. Batch — `PUT …/stock-syncs/{syncId}/batches/{batchNumber}`

`batchNumber` is an integer `1..1000` (anything else is `400 VALIDATION_FAILED`). Body
`{ "items": [ { "sku": "ABC-1", "quantity": 50 } ] }`, 1–1000 items; `sku` a string of 1–255
characters, matched exactly; `quantity` an integer (a fraction is `400`). A negative quantity is stored
as 0.

`200` →

```json
{ "data": { "syncId": "uuid", "batchNumber": 3, "received": 1000, "recognised": 998, "unknownSkus": ["…"] } }
```

`unknownSkus` lists every SKU of this batch no product holds (a variant SKU is one of them); they are
skipped, not refused. Batches may arrive in any order and in parallel. Resending a number replaces
that batch.

Refusals:

- `404 STOCK_SYNC_NOT_FOUND` — no such session (a `syncId` that is not a UUID included);
- `409 STOCK_SYNC_NOT_OPEN` — `details.status` is `completed`, `superseded` or `expired`;
- `422 STOCK_SYNC_DUPLICATE_SKU` — a SKU twice in this batch, or already in another batch of the
  session; `details.skus` lists them, ascending. The refused batch stages nothing.

## 3. Complete — `POST …/stock-syncs/{syncId}/complete`

Body `{ "batchCount": 5 }`, an integer `1..1000`. The staged batches must be exactly `1..batchCount`.

`200` → the summary of §4 with `status: "completed"`. Repeating the completion answers the same
summary and applies nothing again.

Refusals:

- `404 STOCK_SYNC_NOT_FOUND`;
- `409 STOCK_SYNC_INCOMPLETE` — `details: { batchCount, missingBatches: number[], unexpectedBatches:
  number[] }` (unexpected = staged and above `batchCount`). Nothing changes; the session stays open;
- `409 STOCK_SYNC_NOT_OPEN` — `details.status` is `superseded` or `expired` (`superseded` also when
  a completed run of the warehouse already holds this snapshot or a later one — see Concurrency);
- `422 STOCK_SYNC_EMPTY` — no staged SKU is recognised (FR-009); `details.received` is the number
  staged. Nothing changes; the session stays open.

## 4. Status — `GET …/stock-syncs/{syncId}`

```json
{ "data": {
  "syncId": "uuid", "status": "open" | "completed" | "superseded" | "expired",
  "snapshotAt": "ISO", "warehouseCode": "default", "sourceSystem": "erp" | null,
  "startedAt": "ISO", "expiresAt": "ISO", "completedAt": "ISO" | null,
  "receivedBatches": [1, 2],
  "counts": { "received": 0, "recognised": 0, "unknown": 0, "changed": 0, "zeroed": 0, "releasedAllocations": 0 },
  "unknownSkus": ["…"]
} }
```

- `received` — items staged; `recognised` — of those, the ones a product holds; `unknown` — the rest.
  While a session is open these are live; once it ended they are what it held when it ended.
- `unknownSkus` — at most 100, ascending; `counts.unknown` is the full number.
- `changed` — product-level stock rows of named products whose on-hand changed; `zeroed` — rows of
  products left out that went from a non-zero on-hand to 0; `releasedAllocations` — order
  allocations released under FR-016. All three are 0 until the session completed.
- An open session past `expiresAt` is answered `expired` (and recorded as such).

Refusal: `404 STOCK_SYNC_NOT_FOUND`.

## 5. Admin — `GET /api/v1/admin/inventory/stock-syncs/latest`

`inventory:read`. `{ data: <summary of §4 of the last completed session, any warehouse> | null }`.

## Concurrency

- Batch, completion and supersession lock the session row, so a batch cannot land in a session being
  completed.
- Start and completion lock the warehouse row (`for no key update`) before the session row, so they
  serialise per warehouse in one order: a start that waited on a completion reads its snapshot, and
  is refused `422 STOCK_SYNC_SNAPSHOT_INVALID` if it is not later. A completion whose snapshot a
  completed run of the warehouse has reached is refused `409 STOCK_SYNC_NOT_OPEN` with
  `details.status: "superseded"`, and its session is superseded.
- Completion then locks the warehouse's unreleased allocations (when `sourceSystem` is set), by id,
  and its product-level `stock_levels` by `product_id` before writing. Order placement and
  cancellation's release take `stock_levels` rows in the same ascending (product, variant,
  warehouse) order, and release takes allocations by id, so the three serialise without waiting on
  each other crosswise. The new `on_hand` never touches `reserved` except through FR-016, and
  FR-016's decrement is relative to the locked row.
- `inventory.adjusted.v1` goes out after the commit, at most four dispatches in flight; the
  completion's answer does not wait for them.
- A deadlock (`409 TRANSACTION_CONFLICT`) or a 5xx leaves the session as it was; the caller repeats
  the request.
