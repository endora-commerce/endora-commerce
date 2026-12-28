---
"@endora-commerce/contracts": minor
---

**Breaking.** `assetIds` and `initialStock` are no longer members of `createProductRequestSchema`, `updateProductRequestSchema`, `CatalogProductCreateInput` and `CatalogProductUpdateInput`. They were accepted and never written. Add files with `POST /api/v1/admin/catalog/products/:productId/gallery` and set stock with `PUT /api/v1/admin/inventory/levels`. New: `PRODUCT_FIELDS_WRITTEN_ELSEWHERE` names the two with their endpoints (#3600).

`updateProductRequestSchema` and `CatalogProductUpdateInput` take `type`: the stored one may be sent again, another one is refused.
