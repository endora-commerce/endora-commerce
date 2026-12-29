---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-inventory': minor
---

`GET /api/v1/storefront/inventory/stock/:id` answers by the pieces an order can still take, on hand less reserved, in the warehouses that orders on the channel are placed against. It answered by the pieces on hand, so a product whose pieces were all reserved looked available and its order was refused.

A client of the API sees the same fields with other values: `displayBand`, `exactOnHand`, `isOutOfStock` and `showNotifyButton` change as soon as pieces are reserved, not when they leave the warehouse. A warehouse that is switched off no longer counts, and a channel without a warehouse is answered for the default one. Products that may be ordered below zero, or whose stock is not managed, are answered as before.

`POST /api/v1/storefront/inventory/notify-when-available` accepts an address while every piece is reserved.

Part of #377.
