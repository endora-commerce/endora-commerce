---
"@endora-commerce/mod-catalog": minor
---

**Breaking.** A product create or update writes every field it accepts or refuses it by name (#3600). This holds for `POST` and `PATCH /api/v1/admin/catalog/products`, for `PUT /api/v1/catalog/products/by-sku/:sku` and for `create` and `update` of `catalogProductCommandPort`:

- `assetIds` and `initialStock` are refused with `422 VALIDATION_FAILED`; `details.field` names the field and `details.endpoint` the endpoint to use. An empty `assetIds` and `null` are accepted and do nothing; `initialStock: 0` is refused.
- An update that sends a `type` other than the stored one is refused with `409 FIELD_IMMUTABLE`.
- An update writes `downloadAssetId` and `downloadUrl`, which it used to ignore. The product must have exactly one of them if it is virtual and none otherwise, checked only when the request sends one of them. In the upsert by SKU, naming one clears the other, and a request for a known virtual product may now leave out both, which keeps what is stored.
- A create writes `manageStock`, `backorderEnabled`, `lowStockThreshold`, `lowStockThresholdMode`, `fulfilmentStrategy` and `fulfilmentStrategyWarehouseOrder`, which it used to ignore.
