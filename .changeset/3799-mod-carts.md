---
"@endora-commerce/mod-carts": minor
---

`GET /api/v1/cart` answers `productThumbnailUrl` on every line: the picture a listing of the basket's sales channel and language shows of the product, or `null` when it has none or is not available there. The pictures of all lines are read at once. The answers to adding, changing and removing a line do not resolve it and carry `null`, as they do for the name (#3799).
