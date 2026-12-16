---
"@endora-commerce/mod-carts": patch
---

Saving a cart line to a shopping list (`POST /api/v1/cart/items/:itemId/save-to-shopping-list`)
accepts the same lines as updating or removing one: a line of the caller's cart for the request's
sales channel. A line of the same customer's cart on another channel answers `404 NOT_FOUND`
"Cart item not found.", like a line id that does not exist, and adds nothing to the list. The
lookup is `CartService.getCallerLine`, which `updateItem` and `removeItem` now share.
