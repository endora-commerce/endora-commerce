---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-price-lists': minor
---

Every line of a price book's price history (`GET /api/v1/admin/price-books/:id/price-history/:changeId/lines` and `…/price-history/products/:productId`) now carries `labels`, naming what it priced as the price grid does: product name and SKU, variant label and SKU, category path, attribute label and value, in the admin's language (`?lang=`, else the caller's own). A soft-deleted product keeps its name; a product gone from the catalogue keeps its line with `null` names. `priceBookHistoryLineSchema` gains the required `labels` field (issue #470, a stage 3 amendment made with stage 4).
