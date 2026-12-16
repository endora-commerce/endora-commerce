---
"@endora-commerce/contracts": minor
---

`CatalogGalleryPort` gains the required method `primaryImageUrls(productIds, channelId, languageCode?)`: the admin/listing thumbnail of each of a batch of products — the gallery's `thumbnail`, else its `base_image`, else its first item by position, else the first legacy `product_assets` row — as a `Map` holding one entry per requested id (`null` = no image, or the product is gone), as `baseImageUrls` does. `channelId` and `languageCode` scope the gallery as `listForProducts` does; `null` answers the global gallery. The method has no visibility policy: it answers for any id, so callers pass ids they have already vetted.

**Upgrade note.** Callers of the port need no change. An implementation or a test fake of `CatalogGalleryPort` outside this repository must add `primaryImageUrls`.
