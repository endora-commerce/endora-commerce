---
'@endora-commerce/mod-inventory': minor
---

**Breaking.** `POST /api/v1/storefront/inventory/notify-when-available` and `POST /api/v1/catalog/products/:id/notify-when-available` answer `202` with `productId`, `variantId` and `salesChannelCode` in place of `subscriptionId` and `requestedAt`.
