---
"@endora-commerce/contracts": patch
---

`cartViewLineSchema.productThumbnailUrl` was declared and never answered; `GET /api/v1/cart` now answers it, and its description says so. The shape is unchanged (#3799).
