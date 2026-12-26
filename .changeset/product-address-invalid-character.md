---
'@endora-commerce/mod-catalog': patch
---

A product address with a character no product key can hold, such as a control character, now answers `404 PRODUCT_NOT_FOUND` on every public and external product read, as the category resolve does.
