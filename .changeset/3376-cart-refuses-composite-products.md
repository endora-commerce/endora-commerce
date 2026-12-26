---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-carts': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-quick-order': minor
'@endora-commerce/mod-shopping-lists': minor
---

**Breaking.** A bundle or a grouped product can no longer be put into a cart as one line of the set itself. `POST /api/v1/cart/items`, one-click buy, an order created in the admin and an order sent through the API answer `422 CART_PRODUCT_COMPOSITE` (`details.productId`, `details.productType`); until now the line was accepted and the order did not say what to ship. A client that sent the set sends a line for each product it contains, as the storefront's product page does. Lines already in a cart and lines from an accepted quote stay.

- Quick order reports the line as `refused` with this code and adds the others.
- A shopping list, a reorder and a quote turned into a cart leave the line out with the new reason `composite_product`; `CartWritePort.replaceItemsForCustomer` answers the reason `composite`.

Issue #3376.
