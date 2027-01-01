---
"@endora-commerce/contracts": minor
---

A line of a stock settlement (`GET /api/v1/admin/orders/stock-settlement/{id}/items`) may carry `variantSku`, the SKU of its variant; it is `null` when the catalogue no longer has the variant.
