---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-inventory': minor
'@endora-commerce/mod-orders': patch
'@endora-commerce/mod-product-feeds': patch
---

The external catalogue API, the product feeds and the back-in-stock message go by the pieces an order can still take, on hand less reserved, in the warehouses that orders on the channel are placed against. The product page does so already.

**Other systems receive other values.** `availability` of the external catalogue API and the availability of a feed item turn to `out_of_stock` as soon as every piece is reserved, not when the pieces leave the warehouse, and back when a reservation is released. A warehouse that is switched off no longer counts, and a channel without a warehouse is answered for the default one, not for all. The fields and their possible values stay the same. An API key bound to an organization is answered by the warehouses that organization's orders take stock from. `inventoryAvailabilityPort` answers accordingly, and `resolveAvailabilityBands` takes an optional `organizationId`.

A customer who waits for a product is told when an order can take it again: after new stock, after a cancelled order and after a stock synchronisation that releases reservations. Nobody is told while every piece is reserved. `POST /api/v1/storefront/inventory/notify-when-available` asks the same warehouses as the product page, so every product whose page offers the message accepts a request.

`InventoryReservationApplyPort` gains `announceRelease({ productIds })`, called after the transaction of `releaseForOrderItems` has committed. An overlay that replaces the port has to add it.

The basket counts the warehouses assigned to the organization (#3840) as the placement does.

Part of #377.
