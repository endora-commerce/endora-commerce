---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-carts': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-quick-order': minor
'@endora-commerce/mod-quote-requests': minor
'@endora-commerce/mod-shopping-lists': minor
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-i18n': patch
---

**Breaking.** A product sold in variants (`configurable`) is ordered as one of its variants. A line that names none is refused with `422 PRODUCT_VARIANT_REQUIRED`, and one whose variant was deleted or belongs to another product with `422 PRODUCT_VARIANT_NOT_FOUND`; until now both were accepted and the order did not say what to ship. This applies to the basket, the batch add, quick order, one-click buy, shopping lists, a customer's quote request, an order created in the admin and an order sent through the API. A client that sends `productId` alone sends `variantId` as well. `details` names the product, its SKU and every such line.

- Lines already in a basket stay and are marked: `unavailableReason` has the new values `variant_required`, `variant_unavailable` and, on a line priced by a quote, `awaiting_seller`. Placing the order is refused until they are replaced.
- A shopping list and a reorder leave such a line out with the reason `variant_required` or `variant_unavailable`. Quick order rejects a row with the SKU of the product alone as `variant_not_resolved`.
- A quote whose line has no variant cannot be shared, approved or put into the customer's basket by an operator (`409 QUOTE_LINE_VARIANT_MISSING`), nor ordered by the customer (`409 QUOTE_AWAITING_SELLER`). The operator sets the variant of such a line on the quote's detail screen, or with `PUT /api/v1/admin/quote-requests/:id/items/:itemId/variant`, also on a quote the customer already accepted; the price, the quantity and the status stay. With it they may move the validity date to a later one. The customer gets one message when the last variant is set (new e-mail template `quote_request_customer_variant_completed`).
- The quote replies carry `awaitingSeller` and, on each line, `needsVariant`.
- A new order in the admin asks for the variant of such a line.

Issue #3558.
