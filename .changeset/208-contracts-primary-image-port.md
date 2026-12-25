---
"@endora-commerce/contracts": minor
---

**Breaking.** `CatalogGalleryPort` gains the required method `primaryImageUrls(productIds, channelId, languageCode?)`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

`CatalogGalleryPort` gains the required method `primaryImageUrls(productIds, channelId, languageCode?)`: the admin/listing thumbnail of each of a batch of products — the gallery's `thumbnail`, else its `base_image`, else its first item by position, else the first legacy `product_assets` row — as a `Map` holding one entry per requested id (`null` = no image, or the product is gone), as `baseImageUrls` does. `channelId` and `languageCode` scope the gallery as `listForProducts` does; `null` answers the global gallery. The method has no visibility policy: it answers for any id, so callers pass ids they have already vetted.
