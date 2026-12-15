---
"@endora-commerce/mod-carts": patch
---

A cart line that is not in the caller's cart answers as not found, the same way as a line id that
does not exist: `CartService.updateItem` and `CartService.removeItem` (and so
`PATCH` / `DELETE /api/v1/cart/items/:itemId`) refuse it with `404 NOT_FOUND` and the message
"Cart item not found.", where they used to say "Cart not found.". An owner's own line is updated
and removed as before.

`POST /api/v1/cart/items/:itemId/save-to-shopping-list` answers a malformed line id with the same
`404 NOT_FOUND` "Cart item not found." as an unknown one, where it used to answer `500 INTERNAL`.
