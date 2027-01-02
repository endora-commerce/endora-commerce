---
title: Inventory
description: Stock levels, reservations, availability notifications
---

# Inventory (`inventory`)

Multi-warehouse stock module: warehouse identity, per-`(product, warehouse)`
on-hand and reserved counters, sales-channel binding, low-stock alerts,
display bands, backorder + unmanaged + notify-when-available, CSV import,
full stock synchronisation pushed by an ERP, and per-line `stock_allocations`
writes.

This module replaces the foundation's single-bucket model. Migration
`20260503T182812_inventory_workflow.ts` keeps the foundation `stock_levels` table but
extends its uniqueness shape to `(product_id, variant_id, warehouse_id)`,
seeds a `Default` warehouse with the deterministic UUID
`00000000-0000-4000-8000-00000000d017`, and pairs every active sales
channel with that warehouse via the new
`warehouse_channel_assignments` table.

## Module-owned entities

| Entity | Purpose |
| --- | --- |
| `Warehouse` | Stocking location identity (name, code, active flag, contact, address) |
| `StockLevel` | `(product_id, variant_id, warehouse_id)` row carrying `on_hand` + `reserved` |
| `PerVariantProduct` | The products that count stock per variant; a product without a row shares its stock among its variants |
| `WarehouseChannelAssignment` | m:n binding warehouse ↔ sales channel; at most one `is_default = true` per channel |
| `InventoryThreshold` | Display-band thresholds at `global` / `category` / `product` scope |
| `StockAllocation` | One row per `(order_item, warehouse)` — fulfilment provenance + release support |
| `AvailabilityNotification` | Customer or anonymous email subscribed to a back-in-stock signal |
| `StockSync` | One full stock synchronisation pushed by an ERP into one warehouse: its status, snapshot time and, once it has ended, what it received and changed |
| `StockSyncItem` | One staged `(sku, quantity)` line of an open synchronisation; deleted when the synchronisation ends |

## Settings (Module Settings)

Nine keys under the `inventory` group:

| Code | Type | Default | Notes |
| --- | --- | --- | --- |
| `inventory.enabled` | boolean | `true` | The module's activation control (platform-wide); off keeps every warehouse, stock row and pending notification |
| `inventory.display_mode` | string | `band` | Storefront display: `exact` / `band` / `available_or_not` |
| `inventory.fulfilment_strategy` | string | `default_first` | `any` / `default_first` / `lowest_stock_first` / `highest_stock_first` / `defined_order` |
| `inventory.fulfilment_strategy_warehouse_order` | json | `[]` | Walk order for `defined_order` strategy |
| `inventory.global_threshold_high` | number | `100` | Cumulative on-hand at-or-above which a product is "high stock" |
| `inventory.global_threshold_medium` | number | `20` | At-or-above for "medium" |
| `inventory.global_threshold_low` | number | `1` | At-or-above for "low"; below is out-of-stock |
| `inventory.low_stock_alert_recipient_email` | string | `''` | The default sales channel's value counts for every channel. Empty falls back to env `INVENTORY_LOW_STOCK_RECIPIENT` |
| `inventory.allow_negative_stock` | boolean | `false` | The global backorder gate, per sales channel: while `false`, no product accepts an order below its available stock whatever its `backorderEnabled` flag |

## Public surface

Admin routes are gated by `inventory:read` (read) / `inventory:write` (write) —
this module's own codes since 2026-08-29. All 21 used to enforce `orders:read`
and `catalog:write`; see **Permissions** below.

The table lists every admin site. It listed ten until 2026-08-29 and omitted
the per-(product, warehouse) threshold write and both foundation
backward-compatibility routes, which is the kind of gap the four preceding
permission repairs each found in a module page.

| Verb + Path | Permission | Purpose |
| --- | --- | --- |
| `GET /api/v1/admin/inventory` | `inventory:read` | Landing KPIs: products tracked, total on-hand, out-of-stock count, low-stock count, per-warehouse totals. With `?recent=true` the answer may be up to a minute old: the home page asks so, because the read goes through the whole stock |
| `GET /api/v1/admin/inventory/levels` | `inventory:read` | Per-product roster with cumulative on-hand, per-warehouse breakdown, display band |
| `PUT /api/v1/admin/inventory/levels` | `inventory:write` | Set absolute on-hand for `(productId, warehouseId, variantId?)`; emits `inventory.adjusted.v1` |
| `GET /api/v1/admin/inventory/products/:productId/variant-levels` | `inventory:read` | The variants of a product with the stock of each in every warehouse, and how the product counts its stock |
| `POST /api/v1/admin/inventory/products/:productId/split-stock` | `inventory:write` | Give each variant of a product its own stock, with the quantities of all of them in `levels` |
| `POST /api/v1/admin/inventory/products/:productId/share-stock` | `inventory:write` | Return a product to stock shared by its variants, with the quantities given in `levels` |
| `PUT /api/v1/admin/inventory/warehouse-low-stock-thresholds` | `inventory:write` | Per-(product, warehouse) low-stock thresholds |
| `GET /api/v1/admin/inventory/low-stock` | `inventory:read` | Products at their [low-stock threshold](#when-a-product-is-low-on-stock) or below it, 0 included. A product with thresholds per warehouse has `lowStockThreshold` `null` and names the warehouses concerned in `warehouses`. `?limit=` (1–100) answers the first ones only, and `?recent=true` an answer up to a minute old |
| `GET /api/v1/admin/inventory/thresholds` | `inventory:read` | Read global / per-category / per-product display-band thresholds |
| `PATCH /api/v1/admin/inventory/thresholds` | `inventory:write` | Update them |
| `GET /api/v1/admin/warehouses[/:id]` | `inventory:read` | Warehouse list and detail |
| `POST/PATCH/DELETE /api/v1/admin/warehouses[/:id]` | `inventory:write` | Warehouse CRUD; refuses delete when warehouse is a channel default or holds stock |
| `GET /api/v1/admin/sales-channels/:id/warehouses` | `inventory:read` | The channel's bound warehouses |
| `POST/PATCH/DELETE /api/v1/admin/sales-channels/:id/warehouses[/:assignmentId]` | `inventory:write` | Sales channel ↔ warehouse binding with at most one default per channel |
| `GET /api/v1/admin/inventory/availability-notifications` | `inventory:read` | Admin browses the back-in-stock queue |
| `PATCH /api/v1/admin/inventory/availability-notifications/:id` | `inventory:write` | Cancels a subscription |
| `POST /api/v1/admin/inventory/import` | `inventory:write` | CSV stock import (`?dryRun=true` validates without writing); a row for a product that counts stock per variant is refused as `stock_kept_per_variant` |
| `GET /api/v1/admin/inventory/stock-syncs/latest` | `inventory:read` | The last completed stock synchronisation, or `null` |
| `PUT /api/v1/admin/inventory` | `inventory:write` | **Deprecated** foundation single-bucket write; delegates to `StockLevelService.setOnHand` against the seeded Default warehouse |
| `GET /api/v1/admin/inventory/legacy` | `inventory:read` | **Deprecated** foundation single-bucket list |

### Public routes

| Verb + Path | Audience | Purpose |
| --- | --- | --- |
| `GET /api/v1/storefront/inventory/display-mode` | anonymous | Which display mode the request's sales channel uses |
| `GET /api/v1/storefront/inventory/stock/:id` | anonymous | Per-product stock as an order can take it: on hand less reserved, in the warehouses an order on the caller's channel is placed against (narrowed further by the caller's Organization warehouse allow-list when one is set), and in `variants` the stock of each variant when every variant has its own; `404` for a product the caller may not see, judged at the request's channel and language (the `Accept-Language` tags heaviest `q` first, each matched against the channel's languages, else its default) |
| `POST /api/v1/storefront/inventory/notify-when-available` | anonymous or signed-in | Subscribe an e-mail address (in the body) to a back-in-stock signal |
| `POST /api/v1/catalog/products/:id/notify-when-available` | signed-in customer | Subscribe the customer's own e-mail address to a back-in-stock signal |

### API-key routes

Gated by an API key with the `inventory:write` scope, which only an unbound
key can hold. See *Stock synchronisation from an ERP* below.

| Verb + Path | Purpose |
| --- | --- |
| `POST /api/v1/external/inventory/stock-syncs` | Start a synchronisation |
| `PUT /api/v1/external/inventory/stock-syncs/:syncId/batches/:batchNumber` | Stage one batch (replaces a batch sent before under the same number) |
| `POST /api/v1/external/inventory/stock-syncs/:syncId/complete` | Apply the staged stock |
| `GET /api/v1/external/inventory/stock-syncs/:syncId` | Status and counts |

## Permissions

`inventory:read` and `inventory:write`, this module's own since 2026-08-29.

Before that all 21 admin routes enforced two other modules' codes — nine reads
on `orders:read` and twelve writes on `catalog:write`. So whoever could edit a
product description could create, rename and delete a warehouse, rewrite a stock
count, run a CSV import across every product's stock, and bind or unbind a
warehouse from a sales channel; and whoever could read orders could enumerate
every warehouse and the address on it. Neither code names the data being
touched, which is the discriminator permission ownership is decided on: per
route rather than per module.

There is **no data migration**: a role that reached these screens through
`catalog:write` or `orders:read` is granted the new codes explicitly, on
`/admin-roles`, where the manifest puts them automatically. Granting them to
every holder of the old codes would reproduce the over-grant the split removes.

`backend/test/contract/inventory/permission-authority.test.ts` pins both
directions and both old codes.

### Deprecated

Two foundation routes predate the per-warehouse surface above and always
address the seeded Default warehouse. Nothing in the platform calls either one
— no admin screen, no admin API client call, no seed, no script — so they
exist for a deployment's own integration and nothing else. Do not build against
them.

| Verb + Path | Purpose | Replacement |
| --- | --- | --- |
| `PUT /api/v1/admin/inventory` | Set absolute on-hand for `(productId, variantId?)` in the Default warehouse | `PUT /api/v1/admin/inventory/levels`, which takes an explicit `warehouseId` |
| `GET /api/v1/admin/inventory/legacy` | Flat `stock_levels` rows, newest first, optionally filtered by `productId` | `GET /api/v1/admin/inventory/levels` for everything except `variantId` and `updatedAt`, which it does not carry |

The `PUT` now delegates to the same service as
`PUT .../levels`, so it emits `inventory.adjusted.v1` and answers `404` for an
unknown product instead of writing a stock row for one. It will be removed once
a production access log or the deployment owner confirms nothing calls it.

## Stock of a product with variants {#variant-stock}

A product's variants either **share** the product's stock or **each have their own**. It is one rule per product, over all warehouses, and it is asked in one place (`services/stock-scope.ts`) by the order placement, the reservation and its release, the product page, listings, feeds, the "in stock" filter, the alerts and the admin.

- **Shared**, the default. The quantity set for the product serves every variant. Two variants in one order draw on the same pieces: 3 red and 3 blue are refused when 5 are left.
- **Per variant.** Each variant uses only its own quantity. A variant without one is out of stock, and the quantity set for the product itself counts nowhere. An order line without a variant, or with a deleted one, finds nothing in stock.

**What changes it.** The first quantity somebody writes for one variant of the product, 0 included, makes the product count per variant, in every warehouse. That is *Give each variant its own stock* in the product editor (`POST …/products/:productId/split-stock`, which takes the quantities of all variants at once), `PUT /api/v1/admin/inventory/levels` with a `variantId`, a [stock synchronisation](#stock-synchronisation-from-an-erp) that names every variant of a product without stock in another warehouse, or a stock file (*Import / Export*) with a `variant_id`; the file's report names each product it did this to. A file stores such products a few at a time, each with all its rows, so orders go on beside a large one. If the database fails part-way, what is stored stays, the report names every row that may not be, and the same file can be sent again: a quantity that is stored already changes nothing. Give every variant its quantity in the same go. A reservation or a backorder never changes it, and neither does deleting a variant: a deleted variant's quantity stops counting, and the product goes on counting per variant. A `variantId` that is not one of the product's variants is refused. Once the product counts per variant, a quantity for the product itself is refused by the stock file of *Import / Export* and by the file of one warehouse (`stock_kept_per_variant`), as a stock synchronisation reports it as not used: it would count in no total.

**Open orders.** When a product begins to count per variant, the open reservations move to the variants they were made for. A variant can then have more reserved than it has in stock. That is the true state: it is shown as it is, and the variant is not for sale until its stock covers the reservations. An order line without a variant stays reserved on the product. A cancellation gives the pieces back where they are reserved at that time. A reservation for a variant that was deleted meanwhile moves to a row of that variant, which counts nowhere once the write that made the product count per variant is stored, as the rows of deleted variants do: it is in no total and not in the stock export, and a cancellation still gives the pieces back there. A row the deleted variant kept from an earlier time stops counting then too. Should that step fail, the write is stored all the same, and the module does it at its next start. A quantity written for a variant whose row already counts nowhere, because the variant was deleted while the write waited, is refused rather than stored where it would never be sold: `PUT /api/v1/admin/inventory/levels` answers `422`, and a stock file reports the row as `unknown variant_id` and stores the others.

**Two operators.** `PUT /api/v1/admin/inventory/levels` takes an optional `expectedStockMode` (`shared` or `per_variant`): how the caller saw the product count its stock. When somebody changed that meanwhile, nothing is written and the answer is `409 STOCK_MODE_CHANGED`. The product editor always sends it. `split-stock` answers the same when each variant has its own stock already. When a variant was created or deleted meanwhile, it answers `409 STOCK_VARIANTS_CHANGED` and changes nothing.

**Back to shared stock.** `POST /api/v1/admin/inventory/products/:productId/share-stock` takes the pieces the product has **now**, for all variants together:

```json
{ "levels": [{ "warehouseId": "00000000-0000-4000-8000-00000000d017", "onHand": 12 }] }
```

The quantity stored on the product counted nowhere in the meantime and may be long out of date, so it is never put back on sale by itself: a warehouse left out gets 0, and the answer names those warehouses in `zeroedWarehouses`. The variants' quantities are set to 0. Open reservations stay where they are and are taken off the shared quantity. The audit entry `stock_level.share_product_stock` keeps every quantity as it was before. A variant's quantity written at the same moment is either set to 0 with the others or makes the product count per variant again; it is never left where it does not count.

**Alerts.** Both changes compare what the product had before and after, in total or per warehouse, with its [low-stock threshold](#when-a-product-is-low-on-stock).

**In the product editor.** The *Inventory* tab of a product with variants has a section **Stock by variant**: one row per variant with its stock, its reservations split into [not sent yet and sent](#counting-the-shelf), what can be ordered, and a field for a new quantity, for the warehouse chosen above it. While the stock is shared, the section offers **Give each variant its own stock** instead. Its dialog takes the quantities of all variants in every warehouse, beside what the product has there now, and writes them in one go, so no variant is sold out in between. It says that the product's own quantity stops counting, how many reserved pieces move to their variants, and what an ERP has to send from then on. An empty field is 0, and every variant needs one quantity at least. A quantity typed and not applied is asked about before the product is left. Once each variant has its own stock, *Stock by warehouse* shows the totals of the variants and takes no quantity, and **Return to shared stock** asks how many pieces the product has in each warehouse, starting from what its variants have together.

## Per-product flags

Five new fields live on `products` and ride through `PATCH /api/v1/admin/catalog/products/:id`; the product editor's Inventory tab stages them and writes them with the editor's one Save, in `changes.product` of `PUT /api/v1/admin/catalog/products/:id/scoped-values`:

- `manageStock` (default `true`) — when `false`, the storefront treats the product as always available and the cart/order paths skip reservation entirely.
- `backorderEnabled` (default `false`) — when `true` and `inventory.allow_negative_stock` is on for the channel, zero-stock checkout is accepted; the resulting `stock_allocations` row is flagged `is_backorder = true`.
- `lowStockThreshold` — optional integer, the threshold of the product's total stock; when null the highest default of its warehouses counts. Used while `lowStockThresholdMode` is `cumulative`; with `per_warehouse` each warehouse has a threshold of its own. See [When a product is low on stock](#when-a-product-is-low-on-stock).
- `fulfilmentStrategy` — per-product override of the global strategy.
- `fulfilmentStrategyWarehouseOrder` — when the strategy is `defined_order`, the ordered list of warehouse UUIDs to walk.

## Display-band resolution

`(product, category[], global)` triple lookup runs per-key (high / medium / low) so a product can override only `low` while inheriting `high` and `medium` from the global default. The resolver lives at
`packages/modules/inventory/src/backend/services/threshold-resolver.ts` and is a pure function with full unit-test coverage.

The display-band resolver then maps a number of pieces to one of `high | medium | low | out_of_stock | available` (`available` is the special bucket for `manageStock = false`).

The shop's stock answer, `GET /api/v1/storefront/inventory/stock/:id`, goes by the pieces an order can still take: in each warehouse on hand less reserved, by the rule of order placement. A product with 7 pieces on hand that are all reserved is sold out there, and *Notify me* is offered. The admin panel shows on-hand and reserved quantities apart. The number is the total over those warehouses, so with a fulfilment strategy that takes a line from one warehouse only (every strategy except `default_first`), an order can be refused although the total covers it.

The external catalogue API and the product feeds answer by the same pieces for their channel, and so does the back-in-stock message below. An API key bound to an Organization gets the answer for that Organization; a feed belongs to none, so it counts all warehouses of its channel.

## Fulfilment strategies

Five strategies live in `fulfilment-strategy-resolver.ts`:

| Strategy | Behaviour |
| --- | --- |
| `any` | Pick the first warehouse (lex by code) that can satisfy the line in full |
| `default_first` | The only strategy that splits a line across warehouses; default warehouse first, others lex by code |
| `lowest_stock_first` | Pick the warehouse with the smallest sufficient `available` (lex tie-break) |
| `highest_stock_first` | Pick the warehouse with the largest `available` (lex tie-break) |
| `defined_order` | Walk the configured warehouse-id list in order; first sufficient wins |

`defined_order` needs at least one warehouse in its list. The settings, the organization and the product refuse to
save it without one (`422 FULFILMENT_WAREHOUSE_ORDER_REQUIRED`). Where it was saved so before, or the list was
reset to its default, orders take stock as with `default_first`. A list that names only warehouses the order may
not take stock from is kept as it is: such an order is refused.

When `backorderEnabled = true` (and `inventory.allow_negative_stock` is on), all five strategies allow the line to go through with the residual flagged as a backorder against the first-choice warehouse. With `lowest_stock_first` and `highest_stock_first` that is the warehouse with the most `available` pieces (ties by code), and it takes the whole line.

The order-placement path writes one `stock_allocations` row per order item. Cancelling the order gives that stock back: the release decrements `stock_levels.reserved` per allocation and stamps `released_at`. What starts it, and what happens when it cannot complete, is the next section.

## Which warehouses an order takes stock from

One question, answered in one place: `InventoryStockReadPort.listOrderWarehouses(salesChannelId, organizationId)`.

1. The active warehouses bound to the order's sales channel, or the Default warehouse when the channel has none.
2. Of those, the ones assigned to the Organization the order is for, when it has any assigned.

Nothing left after step 2 means that nothing which tracks stock can be ordered: placement answers `409 STOCK_UNAVAILABLE` and names the product. To an administrator who places the order, `error.details.code` is `no_warehouse_for_organization` and the message says that the assigned warehouses are the reason; the buyer reads the message of any product out of stock.

Order placement, the basket, the shop's stock answer, the back-in-stock message, the external catalogue API and the product feeds ask this method. A module that tells a buyer what an order can take asks it as well, and reads the empty answer as *nothing*, never as *no limit*. `listChannelWarehouses` answers step 1 alone.

## Reserve / release contract

`OrderService.placeOrder` locks the stock rows of the whole basket with one `SELECT … FOR UPDATE` inside the placement transaction: every `(product_id, variant_id, warehouse_id)` row of a line that tracks stock, in each of the channel's candidate warehouses, ascending by product, variant (product-level rows first) and warehouse — the order in which a stock synchronisation's completion and a cancellation's release lock them as well. For a product whose variants share its stock that is every row of the product, since each may carry reservations. A product that does not track stock locks nothing. Each line is planned against what the lines before it in the basket left, so two lines of the same product cannot both promise the same units. The default warehouse is resolved from `warehouse_channel_assignments` for the order's sales channel. Concurrent placers serialise; the loser raises `409 STOCK_UNAVAILABLE` unless `backorderEnabled = true` on the product and `inventory.allow_negative_stock` is on for the channel, in which case the line goes through with `is_backorder = true`.

**Before the order.** `inventoryOrderabilityPort.shortagesFor` answers which lines of a basket the placement would refuse, without taking a lock: the same warehouses, the same counted rows less what is reserved, the same strategies, each line planned against what the lines before it left. For a refused line it says whether the product is sold out or only too few pieces are left; how many can be ordered is answered only where `inventory.display_mode` is `exact`. The cart asks it for every line it shows (see the Carts page).

A cancellation owes the release as a **follow-up**. The `orders` module records it in the same transaction as the cancelled status, attempts it in the same request, and retries it from a background sweep until it completes — so a release that fails no longer leaves a cancelled order holding stock with nothing able to give it back. The credit-limit release is recorded beside it and the two are independent: one failing does not hold the other. The `orders` module's page describes follow-ups, the notice on the admin order page and the operator command that repairs orders stranded by an earlier version.

The write itself is this module's: `InventoryReservationApplyPort.releaseForOrderItems` (`@endora-commerce/mod-inventory/ports`) updates `stock_allocations` and `stock_levels` on the transaction the caller opens, so the counter decrement and the `released_at` stamp are one operation. It is idempotent — already-released rows are filtered out by `released_at IS NULL`, so a retry releases nothing a second time — and it never drives `reserved` below zero. After that transaction has committed, `orders` calls `announceRelease`, which tells the customers who wait for one of the products.

While `inventory` is switched off nothing is released: the allocation rows and the counters stay exactly as they were, the wait is not counted as a failed attempt, and the release runs within a minute of the module being switched back on.

### When the stock goes down {#stock-goes-down}

An order's pieces are reserved when it is placed. **When the order is sent, they are taken off the stock**: *On hand* and *Reserved* both go down by the order's quantities, so *Can be ordered* does not change at that moment. Each piece is taken off once:

- An order is sent when it enters the status chosen in **Order status in which the goods are sent** (*Settings* → *Orders*, `orders.stock.sent_status`, *Shipment Sent* by default), or *Completed*, which always counts, **from a status that is not sent**. Moving from one sent status to another, *Shipment Sent* to *Completed* for example, takes nothing off. If the chosen status no longer exists, the settings screen warns about it, and only *Completed* takes stock off.
- An order moved back from sent, to *On Hold* for example, keeps its pieces off the stock. Sending it again takes nothing a second time.
- *On hand* never goes below 0, and neither does *Reserved*.
- A product that reaches its low-stock threshold when an order is sent gets one alert for that order, however many lines it has.

**Cancelling a sent order gives nothing back to the stock.** The pieces have left the warehouse, so the cancellation adds nothing to *On hand*. The cancel dialog of a sent order says so, and lists the products and quantities. **When the parcel comes back, add them by hand**, in the product's *Inventory* tab.

**An order in a sent status whose pieces were never taken off** keeps its reservation until something sends it again. That is an order sent before the upgrade, an order created straight in a sent status, and an order sent while the switch below was off. Moving it between sent statuses takes nothing off. Moving it back to a status that is not sent and sending it again takes its pieces off then, once. Cancelling it frees its reservation, as before this was introduced, and adds nothing to *On hand*. Its cancel dialog says in one sentence that the pieces do not come back by themselves, and that you should check the stock after cancelling. The orders sent before the upgrade are settled as [described below](#settling-sent-before-upgrade).

**A return does not restock.** Accepting or settling a return case changes no stock figure. Add the pieces that come back by hand, once you have checked them.

**With an ERP.** An order that your ERP has confirmed (its external reference from that system is `synced`) is left to the ERP, in each warehouse that the ERP's [stock synchronisation](#stock-synchronisation-from-an-erp) covers. Its pieces stay reserved until the ERP's next run, which writes the ERP's own figure and releases them. Cancelling such an order after it was sent here changes nothing here either: its pieces stay reserved until that run, because the ERP's figure already lacks them. The cancel dialog then lists nothing to add back by hand: it says only that the pieces do not come back by themselves, and that you should check the stock after cancelling. Every other order is taken off when it is sent, also in a shop with an ERP. That includes an order the ERP confirms only after it was sent here: the platform has already taken its pieces off, and the ERP's next figure still counts them, because it does not know that the order left. Until that run, *Can be ordered* is **too high** by the order's pieces. The window lasts from the sending to the first run after the ERP has the order.

**The switch.** **Take sent pieces off the stock** (`orders.stock.consume_on_sent`, on by default) turns all of this off. Off, a sent order's pieces stay in *On hand* and *Reserved* until a stock count or a synchronisation, and cancelling it gives the reservation back, as before this was introduced. Turning it off reverses nothing already taken off, and turning it on again takes nothing off an order sent meanwhile until that order is sent again. It has no effect while *Inventory* is off; an order sent meanwhile is taken off when the module is back.

**Orders sent before the upgrade are not taken off by themselves.** Their pieces stay in *On hand* and *Reserved*, and the stock screens count them as *Sent, not yet taken off*. Moving such an order to *Completed* takes nothing off, and cancelling it frees its reservation, as described above. Settle them once, as [described below](#settling-sent-before-upgrade).

### Settling the orders sent before the upgrade {#settling-sent-before-upgrade}

Orders sent before 0.118.0 still hold their pieces as reserved, and *On hand* still counts them. The screen **Stock of orders sent before the upgrade** (`/orders/stock-settlement`) settles them once. It is not in the sidebar: the command palette finds it (*Settle stock of orders sent before the upgrade*), the *Sent, not yet taken off* figure in a product's *Inventory* tab links to it, and so does the notice beside **Take sent pieces off the stock** while such orders wait. It needs the **Manage stock and warehouses** permission (`inventory:write`); order numbers are shown only to roles that may also read orders. A settlement covers the orders of every customer, so an administrator who sees only some customers (a sales representative) is refused, and is not led there from the inventory tab or the notice. It works only while that switch is on and *Inventory* is on. Nothing is settled by itself. Its dates are in the time zone of the default sales channel, set on that channel's page, and each time names its zone.

**Prepare a preview.** Preparing writes no stock. For each sent order that still holds pieces, the preview decides one outcome per line, from the stock history since the order was sent:

- **Taken off on hand** — nothing has counted the row since the sending: the pieces come off *On hand* and *Reserved*, as if the order had been sent today.
- **Reservation freed** — a hand count or a stock run after the sending already left them out of *On hand*: only the reservation is freed, and *Can be ordered* rises.
- **Left to the next stock run** — your ERP confirmed the order and synchronises that warehouse: its next run settles it.
- **Listed for you** — the history cannot tell whether *On hand* still holds the pieces, for example because the row was counted by hand after the sending.

The preview shows these totals, the products whose *Can be ordered* rises, and every line with its reason; the lines filter by outcome and by reason. On the *Listed* tab, confirm a line only after counting the shelf, when *On hand* already leaves its pieces out: choose **Free the reservation (on hand matches the shelf)**, for one line or for a selection. If *On hand* still counts them, they can be sold twice. Confirming frees the reservation and never takes anything off *On hand*. A preview with nothing to write says so and offers no apply.

**Apply.** **Apply…** says how many pieces *On hand* loses, how many *Reserved* loses, across how many products, and that it cannot be undone; tick the box to go on. Listed lines you did not confirm, and lines left to the ERP, keep their reservation. It runs in the background in batches, with a progress bar. Each line is checked again first: a line whose order was cancelled or moved back, whose row was counted or synchronised after the preview, or whose ERP confirmed the order meanwhile is left as it is and shown as *Changed since the preview*. A line you confirmed is freed only if nothing counted its row after your confirmation. If a batch fails, it is rolled back whole; **Continue applying** carries on from there. At the end, the screen shows what was written, what changed since the preview, and whether anything was written otherwise than the preview showed. One low-stock e-mail covers the whole settling, and whoever waits for a product a freed reservation made orderable again is told once.

**Goods that came back and were not entered into stock have to be entered by hand after the settling.** The settling cannot see a parcel that came back: enter its pieces in the product's *Inventory* tab.

**With an ERP, synchronise before you prepare the preview.** The preview reads the stock history: a line whose row a synchronisation read after the sending is freed (or listed, for a product whose variants hold their own stock) instead of taken off, because that reading already left the pieces out of *On hand*. A synchronisation that lands after the preview changes the line, and the apply leaves it as *Changed since the preview*. Synchronise, prepare the preview, then apply without a synchronisation in between.

Without the admin screen, `pnpm run cli orders stock-settlement` prepares the same preview, `--apply --settlement=<id>` applies it, and `--abandon` closes it.

### Counting the shelf while orders go out {#counting-the-shelf}

*On hand* is what is in the warehouse, except for the pieces of orders that are sent and not yet taken off. The stock screens show three figures beside it, per warehouse:

- **Reserved, not sent yet** — pieces of orders that have not left the warehouse. They are on the shelf.
- **Sent, not yet taken off** — pieces of sent orders that *On hand* still counts: orders sent before the upgrade, orders your ERP has confirmed and its next run has not settled yet, orders sent while the switch was off, and orders whose taking-off is still waiting, for example for *Inventory* to be switched back on. They are no longer on the shelf.
- **Can be ordered** — *On hand* less everything reserved. A negative figure is a backorder.

The two reserved figures always add up to *Reserved*. They count the orders of every organization, whichever organizations the administrator sees, because stock is shared by all of them.

**What to type after counting the shelf.** Type what is on the shelf **plus** the pieces sent and not yet taken off. Where a warehouse has any, the product editor says so under the quantity: *Type what is on the shelf plus N: pieces already sent that on hand still counts, until their order is settled or your ERP's next stock run.* For example, with 8 pieces on the shelf and 2 sent and not yet taken off, type 10: *Can be ordered* then shows what is really free. Typing only the 8 on the shelf would take the 2 sent pieces off twice, once now and once when their order is settled. Where the hint is not shown, type what is on the shelf.

The figures are on `GET /api/v1/admin/inventory/levels` (`reservedNotSent`, `reservedSent` and `available` per warehouse, and their `cumulative…` sums) and on `GET /api/v1/admin/inventory/products/:productId/variant-levels` (the same per level, and `sentByWarehouse` per variant). `inventory` asks `orders` for the sent lines of the products shown, through `orderReadPort.listSentLines`, and sums the open reservations of those lines itself; the answers hold the sums only. An allocation taken off the stock is no longer open, so it is not among them. A reservation made before 0.118.0 recorded no stock row; it is counted on the row of its line's own product, variant and warehouse, as the release counts it. When `orders` cannot answer, both routes answer `503` rather than show 0 sent pieces.

**For integrators.** Taking the pieces off is `InventoryReservationApplyPort.consumeForOrderItems` (`@endora-commerce/mod-inventory/ports`), the `stock.consume` follow-up of the order's first entry into a sent status, retried like a release. It stamps the allocation's `consumed_at` and `released_at` with one instant, so every reader of open reservations stops counting it. It takes the allocations ascending by id and then the stock rows ascending by (product, variant, warehouse), the order every other stock write takes them in. The one handler of an order's stock settles a waiting take-off before a release of the same order, whichever runs first. Which source systems synchronise which warehouse is kept in `stock_sync_sources`, written by each completed run that names its `sourceSystem`.

## Stock synchronisation from an ERP {#stock-synchronisation-from-an-erp}

An ERP that holds the real stock pushes it **whole**, on its own schedule, and
the platform then holds exactly that stock. A product the ERP leaves out is set
to 0: absence from a full synchronisation means *no stock*, with no switch to
turn that off. Because a full stock is a few thousand lines, it arrives in
numbered batches, and nothing changes until the ERP says the run is complete.

**A SKU is matched exactly, so a near miss empties a product.** A SKU that
differs from the product's by letter case or by a space matches no product: it
is reported as unknown, and the product it was meant for counts as left out —
its stock is set to 0.

**A run, step by step.**

1. `POST /api/v1/external/inventory/stock-syncs` with `snapshotAt` — when the
   ERP **read** its stock — and optionally `warehouseCode` (the Default
   warehouse when absent) and `sourceSystem`. The answer carries the `syncId`.
2. `PUT …/stock-syncs/{syncId}/batches/{n}` for `n` = 1, 2, … with
   `{ "items": [ { "sku": "…", "quantity": 12 } ] }`, at most 1000 items per
   batch and 1000 batches. Batches may arrive in any order and in parallel.
   Sending a batch number again replaces that batch, so a retry after a timeout
   is safe. Each answer lists the SKUs no product and no variant
   holds.
3. `POST …/stock-syncs/{syncId}/complete` with `{ "batchCount": n }`. In one
   transaction every named product gets its quantity and every other
   product-level stock row of the warehouse gets 0. A repeated completion
   answers the same and applies nothing again.

**What is refused, and what that leaves.** A completion with a batch missing,
or one numbered above `batchCount`, is refused with
`409 STOCK_SYNC_INCOMPLETE` naming the numbers; nothing changes and the run
stays open, so the ERP sends what is missing and completes again. A run that
recognised no product at all is refused with `422 STOCK_SYNC_EMPTY` — an empty
or wrongly keyed run must not set the whole warehouse to 0. A SKU sent twice,
in one batch or in two, is refused with `422 STOCK_SYNC_DUPLICATE_SKU`. A run
not completed within 60 minutes of its start expires, and starting a new run in
the same warehouse supersedes the open one; either way the old run changes
nothing and answers `409 STOCK_SYNC_NOT_OPEN` from then on. Expiry is noticed
when the run is next touched — there is no timer — and an expired run changes
nothing whether or not anyone noticed.

**Items.** A SKU matches the SKU of a product or of a variant exactly. An unknown
SKU does not fail its batch: it is reported and skipped. A negative quantity is
stored as 0; a fraction is refused.

**Products with variants.** Send the SKUs of the variants
to give each its own stock, or the SKU of the product for stock they share.

- **The stock is shared and the run names every variant**: each variant has its
  own stock from this run on, in every warehouse, and the open reservations move
  to their variants. This happens only when no other warehouse has stock of the
  product, because that quantity would count nowhere from then on.
- **The stock is shared, and a variant is missing from the run or another
  warehouse has stock of the product**: nothing is switched. The product's stock in
  this warehouse becomes the **sum of the variants named**, or the quantity sent
  under its own SKU when the run has that too. Any variant can then be sold from
  it. For a product with stock in several warehouses, give each variant its own
  stock in the product editor first.
- **The product counts per variant already**: the variants named get their
  quantity, and a variant that is **left out is set to 0** in this warehouse, as a
  product is. Send a variant that is sold out with the quantity 0 rather than leave
  it out: the stock is the same, and the run then reports only what is missing by
  mistake.
- **The product counts per variant and the run names none of its variants**: when
  the run leaves the product out, or sends its own SKU with the quantity 0, every
  variant gets 0 in this warehouse. A quantity above 0 is not used, because
  nothing says which variants have it; the variants keep theirs.

The summary names these products and variants in `variantStock`, and the
Inventory screen shows them with the last synchronisation. The operator also gets
the **Stock of variants after a stock synchronisation** transactional e-mail
(`stock_sync_variants`), sent to the recipient of the low-stock alerts, when the
run switched a product, set a variant it left out to 0 or could not use what it
was sent. After that it is sent again only for a SKU that the warehouse's run before
did not report. `variantStock` lists the first 100 SKUs of each kind and their
number, so a SKU that takes the place of another beyond the first 100 goes unnoticed.

**Orders.** The synchronisation writes `on_hand` only; `reserved` goes on
deducting orders placed on the platform, so an order awaiting payment stays
deducted. An order the ERP already holds would then be deducted twice — once in
the ERP's figure and once in `reserved`. When the run names a `sourceSystem`,
the completion releases the allocation of every order whose external reference
from that system is `synced` and was recorded at or before `snapshotAt`. A
later order stays deducted until the next run: where timing is uncertain the
platform understates stock, never overstates it — except for an order sent here
before the ERP has it (see [When the stock goes down](#stock-goes-down)). Cancelling an order released
this way gives nothing back on the platform; the ERP returns it with its next
stock. Without `sourceSystem` nothing is released. The references are what an
integration handing orders to the ERP records through
`orderCommandPort.setExternalReference`; until one does, an order's pieces are
taken off the stock when it is sent, as in a shop without an ERP: see [When the stock goes down](#stock-goes-down).
An allocation already taken off is neither released nor taken off *Reserved*
again by a run.

A reservation is released only where the run set the quantity, 0 for what it left
out included. The reservations of a product that counts per variant and was sent
only under its own SKU, with a quantity above 0, go on counting.

**Out of scope.** A partial (delta) synchronisation does not exist: every run is
the whole stock.

**What is recorded.** A completion that changed a stock level or released an
allocation writes one audit entry, `stock_sync.complete`, carrying counts and
no rows, and emits `inventory.adjusted.v1` once per changed level, after the
commit, and tells the customers who wait for a product of which a quantity rose or a
reservation was released (see *Notify-when-available*). Each of
those events names the run in `syncId`, which no other change sets. The run itself is kept — its counts and up to 100 unknown SKUs — and
the Inventory screen shows the last completed one; finished runs older than
30 days are deleted when a new run starts, except the last completed run of
each warehouse. The events go out a few at a time and the completion does not
wait for them. The products a run takes to their low-stock threshold are
reported in one e-mail (see *Low-stock alerts*).

**Switched off.** With this module or `api_keys` off, the four routes answer
`503 MODULE_DISABLED`. The partner integration guide carries the exact request
and response shapes.

## Notify-when-available

The customer subscribes through either `POST /api/v1/catalog/products/:id/notify-when-available` (signed-in customers; their account's e-mail address is used) or `POST /api/v1/storefront/inventory/notify-when-available` (anonymous or signed-in; the e-mail address is supplied in the body). Subscription is refused with `PRODUCT_UNMANAGED_STOCK` when the product has opted out of stock tracking, and asking again leaves the earlier request as it is.

Both routes answer `202` with the product, the variant (or `null`) and the code of the sales channel of the request (`productId`, `variantId`, `salesChannelCode`). The answer is the same whether or not the address had asked before.

A request is accepted while an order can take none of the product: by the same pieces, in the same warehouses, as the shop's stock answer for that channel and Organization. So every product whose page offers *Notify me* accepts one.

The message goes out when an order can take the product again, whatever made that so: new stock, a cancelled order, or a stock synchronisation that releases reservations. Nobody is told while every piece is reserved, and nobody is told when an order is sent, because on hand and reserved then fall together. Each request is judged in the warehouses of its own channel; one made before the channel was recorded is judged over all warehouses. While a product's [variants share its stock](#variant-stock), the message reaches everybody waiting for the product or any variant of it. Once each variant has its own, it reaches those who wait for a variant that can be ordered, and those who named no variant when any can.

Before anything is sent, the fan-out reads the product once and checks its global state:

- **Deleted, or no longer found** — nothing is sent and every queued subscription for it is cancelled. A delete cannot be undone, so the product will not come back.
- **Archived, switched off (`inactive`), or outside its publication window** — nothing is sent and the subscriptions stay queued. Each of these can be reversed (a restore, switching the product back on, the window opening), and the subscriber asked to be told when they can buy the product.
- **Otherwise** — every queued subscriber is e-mailed and the subscription is marked notified.

The check reads the product's global state only. Status, window or audience overrides for a sales channel or a language are not consulted.

**A deleted variant.** A request for a variant the product no longer has is cancelled, and nobody is e-mailed; the admin list shows it as cancelled. That happens when the variant is deleted, which matters most while each variant has its own stock, because no restock would ever reach the request; when the module starts after a variant was deleted while it was off; and at the latest when the product's shared stock returns, which tells only those waiting for a variant the product still has, or for none. Deleting a variant cannot be undone: a variant created again with the same SKU is a new variant, and requests for the old one are not carried over. A variant deleted together with its product, or one of a product that is archived and restored later, still exists for this purpose, so its requests stay queued; those of a deleted product are cancelled at its next restock, as above. A message that is being sent when the variant is deleted is finished, and its request is recorded as notified; a request cancelled before its message is never sent.

A subscription records the sales channel and the language it was made in: the channel the request resolved to, and the language resolved from the request's `Accept-Language` against that channel's languages (the channel's default language when it serves none of them). The e-mail names the product as the subscriber saw it — its channel × language name, else its channel name, else its global name. A subscription made before the channel and language were recorded, or whose channel has since been deleted, gets the global name. The message itself is the **Back in stock notification** transactional e-mail (`availability_back_in_stock`), which an operator edits in the e-mail builder like any other, and it is rendered in the subscription's channel and language too: the channel's override for that language, else the global override, else the shipped default (English and Polish). A subscription made before the channel and language were recorded, or whose channel has since been deleted, is rendered on the system-default channel in its default language. An operator who switches the e-mail off stops it for every subscriber: the subscriptions are consumed and nothing is sent — not a fallback text.

**After a stock file.** A stock file, the one of *Import / Export* or the one of a single warehouse, tells the customers who wait by the same rules, once each. The import does not wait for the messages: it puts up to two jobs in the queue `inventory.stock-import-notices`, one for the low-stock e-mail of the file and one for the customers' e-mails. A stock synchronisation and a cancelled order use the same queue. When that job runs, a product that is sold out again is passed over and its customers keep waiting. A job that fails is tried again, up to five times in all. Each customer is marked as told right after their message, so another try writes only to the others, and it does not send the low-stock e-mail again. Only a process that stops between a message and its mark can send that one message twice. Without a queue the process that ran the import sends the messages after it has answered. An import that broke off tells what it stored.

`inventory.adjusted.v1` of a warehouse file names the file in `importId`. The file of *Import / Export* emits no such event.

**Known limitation.** The fan-out runs when a quantity rises or a reservation is released. If a product is restored or switched back on while it already has stock, or a warehouse with stock is switched on or assigned to the channel, the queued subscribers are not notified until the next time that happens.

## When a product is low on stock

One rule (`services/low-stock-rule.ts`) decides for the mark and the *Low stock* filter of the Inventory list, its count on the landing page, the *Low stock* filter of the catalogue's products, the **Low stock** screen and the e-mails. Only products whose stock is managed are asked. Which threshold counts depends on the product's **Low-stock threshold** mode:

- **One threshold for the total** (`cumulative`): the product's own threshold, or, when it has none, the highest default threshold of the warehouses it has stock rows in. The stock of all warehouses together is compared with it.
- **A threshold per warehouse** (`per_warehouse`): the product's threshold for the warehouse, or, when it has none there, the warehouse's default. Each warehouse is compared on its own, and one is enough. The product's shared threshold may stay stored from before the switch; nothing reads it.

Without any of these thresholds a product is never low. The Inventory list and both filters show a product as low while there is something left of it: at 0 it is out of stock. The **Low stock** screen and the e-mails include 0.

## Low-stock alerts

`LowStockAlertService` listens for the same event. When a change takes a product from above its threshold to the threshold or below it, one e-mail goes to the recipient configured by `inventory.low_stock_alert_recipient_email`. The detector is platform-wide, not per-channel. A fall straight to 0 counts; a product that is low already is not announced again until it has been above its threshold.

For a product with a threshold per warehouse the e-mail names the warehouses the change took to theirs, each with its quantity and its threshold: one e-mail for the product and the change, however many warehouses there are. In the template these are `warehouseList`, one line per warehouse, and `warehouses`, for a `{{for}}` block with `name`, `code`, `onHand` and `threshold`; both are empty for a product with one threshold.

A stock synchronisation and a stock file (*Import / Export* and the file of one warehouse) send one
e-mail for the whole run instead: the **Low stock after a stock update** transactional e-mail
(`low_stock_digest`), to the same recipient. It lists the products the run took to their threshold or below it, lowest stock first, with their on-hand and
threshold, per warehouse where the thresholds are: at most 50, then how many more there are. A run that took no product there sends
nothing. A connector that calls the import port in batches gets one e-mail per batch, because each call
is a run of its own. It is a separate transactional e-mail, so an operator edits it and switches it on and off
apart from the single alert (`low_stock_alert`), which every other stock change still sends.

The alert, the digest and the message about variants are written in the system-default channel's default language. The same language is
used for its transactional e-mail template and for the plain-text message sent when that
template is not available. The plain text comes from this module's bundle
(`lowStockAlert.email.*`, `lowStockDigest.email.*`, `stockSyncVariants.email.*`); it is English when the channel's language is not enabled on the
Languages screen.

## Boot-time reconciler

`WarehouseChannelReconciler` runs at boot AFTER `DefaultChannelReconciler` so every active sales channel ends up paired with at least one warehouse and exactly one `is_default` assignment. The reconciler is idempotent and handles the case where channels are created post-migration.

## Constants

- `DEFAULT_WAREHOUSE_ID` = `00000000-0000-4000-8000-00000000d017`
- `DEFAULT_WAREHOUSE_CODE` = `default`

Both are exported from `packages/modules/inventory/src/backend/entities/warehouse.entity.ts`.

## When a customer is anonymised {#anonymised-customers}

When a customer account is anonymised, the back-in-stock requests that the customer made while signed
in are deleted, whether or not their message went out. A daily pass (queue
`inventory.customer-erasure`) does the same for accounts anonymised earlier and for accounts that no
longer exist. The audit history gets one entry per account, with the number of requests only. A
request of a guest, who gave only an e-mail address, stays.

An account that is only deleted can still be restored, so its rows stay until it is anonymised. While
this module is off nothing is deleted: see *Personal data in a switched-off module* in the *Module
lifecycle* guide.

## When organizations are merged {#when-organizations-are-merged}

Back-in-stock notification requests of the duplicate's members move to the organization that
stays. See *Merging duplicate organizations* in the Organizations documentation.
