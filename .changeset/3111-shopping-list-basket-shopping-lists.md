---
"@endora-commerce/mod-shopping-lists": minor
---

The module registers itself with the basket at boot, so saving a basket line to a list and taking a list into the basket need nothing from the composition. The contribution point `shoppingListServiceSink` is deprecated: it is still called, and nothing needs it (#3111).
