---
"@endora-commerce/contracts": minor
---

**Breaking.** `InventoryAvailabilityPort` gains the required method `resolveVariantAvailability(variants, salesChannelId)` (#3571). It answers `inStock` by variant id, for every variant asked for: the product's stock while its variants share it, the variant's own once the product counts stock per variant. An implementation or a decorator of `inventoryAvailabilityPort` outside this repository adds the method; a caller needs no change.
