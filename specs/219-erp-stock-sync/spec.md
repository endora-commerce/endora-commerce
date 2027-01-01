# Feature Specification: Full stock synchronisation pushed by an ERP

**Feature Branch**: `feat/219-erp-stock-sync`
**Created**: 2026-12-22
**Status**: Draft
**Input**: An ERP is the source of truth for stock. It pushes its complete, real stock to the
platform on a schedule (every ten minutes, some thousands of products), split into batches. The
platform recognises where one synchronisation begins and ends, sets every product the ERP left
out to zero, and never zeroes anything after an interrupted run.

## Why the API module, and where the endpoint lives

`api_keys` is sufficient for authentication: it issues the bearer token and gates the route with
`requireApiKey(scope)`. It owns no domain data, so the endpoint is `inventory`'s (Principle I), as
`catalog` owns `/api/v1/external/catalog/*`. Two things are missing today and are this feature: a
scope for stock, and a synchronisation session.

Rejected: `PUT /api/v1/admin/inventory/levels` (one row per call, administrator session);
the CSV import (a file, no zeroing); `inventoryStockImportPort` (in-process, all-or-nothing on one
unknown SKU); polling the ERP (the ERP initiates).

## User stories

1. **P1** An integrator pushes a full stock in batches and closes it; the platform then holds
   exactly that stock.
2. **P1** An integrator's run breaks off; no stock changes, and the next run starts cleanly.
3. **P1** Orders the ERP does not know yet stay deducted after a synchronisation; orders it knows
   are not deducted twice.
4. **P2** An operator sees when stock was last synchronised, and what was not recognised.

## Requirements

**Session and batches**

- **FR-001** A synchronisation is started, filled with numbered batches, and completed. Every batch
  names its synchronisation in the path.
- **FR-002** Batches may arrive in any order and in parallel. Sending the same batch number again
  replaces that batch, so a retry after a timeout is safe.
- **FR-003** Batches are staged. No stock level changes before completion.
- **FR-004** Completion declares `batchCount`. If any of batches `1..batchCount` is missing, or a
  higher number was received, it is refused, names the numbers, changes nothing, and the
  synchronisation stays open so the caller can send what is missing.
- **FR-005** Completion applies everything in one transaction: named products get their quantity,
  and every other product-level stock row of that warehouse gets 0.
- **FR-005a** *(owner, 2026-12-22)* A SKU absent from the synchronisation means stock 0, by default and
  with no switch. A product that never had a stock row in the warehouse reads as 0 on the storefront
  and at order placement without one being created.
- **FR-006** Repeating a successful completion answers the same result and applies nothing again.
- **FR-007** A synchronisation not completed within 60 minutes of its start expires. An expired
  one changes nothing, ever.
- **FR-008** Starting a synchronisation supersedes an open one of the same warehouse. A late batch
  or completion of the old one is refused. A start and a completion of one warehouse serialise, so a
  start that waited on a completion is held to that completion's snapshot; and a completion whose
  snapshot a completed run of the warehouse has reached or overtaken is refused, its session
  superseded — an older snapshot never overwrites newer stock.
- **FR-009** Completion that recognised no product is refused: an empty or wrongly keyed run must
  not zero the whole warehouse.
- **FR-010** One SKU in two batches, or twice in one batch, is refused with the SKU named: silently
  picking one of two quantities hides an error in the source.

**Items**

- **FR-011** An item is `sku` + `quantity`. SKU matches the product's SKU exactly.
- **FR-012** An unknown SKU does not fail the batch. It is reported in the batch answer and in the
  summary, and skipped.
- **FR-013** `quantity` is an integer. A negative one is stored as 0 (an ERP's available-to-sell
  goes negative on oversale). A fraction is refused.
- **FR-014** At most 1000 items per batch, and at most 1000 batches.

**Orders and double counting**

- **FR-015** The synchronisation writes `on_hand` only. `reserved` keeps deducting orders placed on
  the platform, so an order awaiting payment stays deducted.
- **FR-016** On completion, an unreleased allocation in that warehouse is released when its order
  has an external reference in state `synced`, from the system named by the synchronisation,
  recorded at or before `snapshotAt`: the ERP's figure already contains it.
- **FR-017** An order accepted after `snapshotAt` stays deducted until the next synchronisation.
  Where timing is uncertain the platform understates stock, never overstates it.
- **FR-018** Cancelling an order whose allocation was released this way returns nothing on the
  platform; the ERP returns it with its next stock.
- **FR-019** Without `sourceSystem` no allocation is released.

**Access, audit, visibility**

- **FR-020** New API key scope `inventory:write`, for unbound keys only. The issuer must hold it.
- **FR-021** Completion is one Command with one audit entry carrying counts, not rows. A
  completion that changed no level records no audit entry; the session row is its record.
- **FR-022** `inventory.adjusted.v1` is emitted after the commit, once per level that changed, with
  a bounded number of dispatches in flight. The completion's answer does not wait for them, and a
  handler that fails neither fails the completion nor stops the other events.
- **FR-023** The Inventory screen shows the last completed synchronisation: time, counts, unknown
  SKUs. No storefront response carries it.
- **FR-024** With `inventory` or `api_keys` off the routes answer 503 `MODULE_DISABLED`.
- **FR-025** Finished sessions older than 30 days are deleted when a new one starts, except the
  newest completed run of each warehouse, which FR-008's check and FR-023 read; staged items are
  deleted as soon as their session ends.

## Out of scope

- Storefront labels, thresholds, and lead times.
- Product variants: levels with a `variant_id` are neither written nor zeroed, and a variant SKU is
  reported as unknown.
- Handing orders to the ERP. FR-016 consumes what such an integration already records through
  `orderCommandPort.setExternalReference`; until one does, allocations stay until cancellation.
- Partial (delta) synchronisation.

## Success criteria

- **SC-001** 5000 products in 10 batches complete within 5 s of the completion call on the test
  database.
- **SC-002** A completion interrupted at any point leaves either the old stock or the new, never a mix.
