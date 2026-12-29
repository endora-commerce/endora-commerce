---
"@endora-commerce/contracts": minor
---

New `checkoutExtensionsSchema` and `CheckoutExtensions`: what the storefront checkout's sections hand an order placement, per module id an object of the section's local names to values, at most 16 KiB as JSON (`CHECKOUT_EXTENSIONS_MAX_BYTES`) (#2681). New `placeOrderRouteRequestSchema`, the body of `POST /api/v1/orders`: `placeOrderRequestSchema` with an optional `extensions`. `PlaceOrderRequest` does not change.
