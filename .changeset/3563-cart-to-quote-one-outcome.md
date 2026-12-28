---
"@endora-commerce/mod-carts": patch
---

A cart gives one order or one quote request, never both (#3563). Converting a cart to a quote request while it was being ordered created the quote request as well and answered `500`; it now waits for the order and answers `409 VERSION_CONFLICT` (`details.code: 'cart_ordered'`), and no quote request is made. When the order is not done after 10 seconds, the answer is `cart_busy` and nothing is changed. A cart closed by the abandonment sweep or by a change of organization meanwhile is refused as well. One process converts at most two carts at a time; the others wait within the same 10 seconds. Converting the same cart twice at once gives one quote request, and both requests answer with it. When the quote request cannot be made, the cart stays open with its lines. The `cart_busy` message now names both reasons, an order and a quote request.
