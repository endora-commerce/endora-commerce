---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-blog": patch
---

Linking a missing or hidden main image now answers `404 ASSET_NOT_FOUND` with `details.assetId`, matching `assets_library` and Page Builder content refusals instead of a bare `NOT_FOUND`.
