---
'@endora-commerce/mod-catalog': patch
---

The reference storefront resolves a category address outside ASCII. A former spelling such as `Śruby_M8`, which the upgrade to 0.117.0 respells, now answers its 308 there; before, the storefront encoded the key twice and answered "not found". The upgrade page says which storefront changes come before the storefront is built and serves this release.
