---
"@endora-commerce/mod-carts": minor
---

Saving a basket line to a shopping list, and taking a list into the basket through `POST /api/v1/cart/from-shopping-list/:id`, work on every installation. An instance made with `endora new instance` answered `503 MODULE_DISABLED` to both with shopping lists switched on, because only this repository's own composition joined the two modules. New port `cartShoppingListRegistry`; a composition that contributes `cartShoppingListBridge` keeps its own (#3111).
