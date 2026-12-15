---
"@endora-commerce/mod-carts": patch
---

Updating or removing a cart line that is not in the caller's cart (`CartService.updateItem`,
`CartService.removeItem`, `PATCH` / `DELETE /api/v1/cart/items/:itemId`) answers `404 NOT_FOUND`
"Cart item not found.", the same as a line id that does not exist. Saving such a line, or a
malformed line id, to a shopping list (`POST /api/v1/cart/items/:itemId/save-to-shopping-list`)
answers the same `404`. An owner's own line is updated, saved and removed as before.
