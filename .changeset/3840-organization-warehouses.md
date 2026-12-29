---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-i18n': minor
'@endora-commerce/mod-inventory': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-organizations': minor
---

**Breaking.** The warehouses assigned to an organization bind its orders (issue #3840). Before, they changed only the stock shown on the product page, and an order took its stock from any warehouse of the sales channel.

- An order takes stock from the channel's warehouses that are assigned to the organization, whoever places it: checkout, one-click buy, an accepted quote, an administrator, the external API. No warehouse assigned: as before.
- A list with none of the channel's warehouses leaves nothing that tracks stock to order there. The organization's page warns about it, and an administrator who places such an order reads the reason (`details.code`: `no_warehouse_for_organization`).
- `InventoryStockReadPort` gains `listOrderWarehouses(salesChannelId, organizationId)`. A deployment that replaces this port answers the new method.
- Orders already placed, and their reservations, are not changed.
