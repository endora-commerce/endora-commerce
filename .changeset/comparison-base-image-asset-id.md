---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-catalog": minor
---

**A comparison product carries its base image's asset id.** `comparisonProductSummarySchema` gains `primaryAssetId` (uuid, nullable, optional): the assets-library id behind `primaryAssetUrl`, `null` with it. `CatalogGalleryPort` gains `baseImages(productIds, channelId, languageCode?)`, answering `Map<productId, CatalogBaseImage | null>` with `{ assetId, url }` — the same holder and the same one entry per requested id as `baseImageUrls`, which `catalog` now answers from it.
