---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-carts': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-quick-order': minor
'@endora-commerce/mod-quote-requests': minor
'@endora-commerce/mod-shopping-lists': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-i18n': patch
---

**Breaking.** A product sold in variants (`configurable`) is ordered as one of its variants. A line that names none is refused with `422 PRODUCT_VARIANT_REQUIRED`, and one whose variant was deleted or belongs to another product with `422 PRODUCT_VARIANT_NOT_FOUND`; until now both were accepted and the order did not say what to ship. This applies to the basket, the batch add, quick order, one-click buy, shopping lists, a customer's quote request, an order created in the admin and an order sent through the API. A client that sends `productId` alone sends `variantId` as well. `details` names the product, its SKU and every such line.

- Lines already in a basket stay and are marked: `unavailableReason` has the new values `variant_required`, `variant_unavailable` and, on a line priced by a quote, `awaiting_seller`. Placing the order is refused until they are replaced.
- A shopping list and a reorder leave such a line out with the reason `variant_required` or `variant_unavailable`. Quick order rejects a row with the SKU of the product alone as `variant_not_resolved`.
- A reorder says how many lines went into the basket (`addedCount`). A buyer's copy of an order to a quote request leaves such a line out and names it in the new `unavailableItems`; an operator's copy keeps it, and the quote waits for its variant.
- A grouped product or a bundle whose member is sold in variants asks for that member's variant on its page, and adds nothing while one is missing. In the storefront's product reply such a member carries `variants` and, when they have prices of their own, `priceVariesByVariant`. A required member with no variant left makes the set not for sale.
- The quick-order search marks a product sold in variants with `variantRequired`.
- A quote whose line has no variant cannot be shared, approved or put into the customer's basket by an operator (`409 QUOTE_LINE_VARIANT_MISSING`), nor ordered by the customer (`409 QUOTE_AWAITING_SELLER`). The operator sets the variant of such a line on the quote's detail screen, or with `PUT /api/v1/admin/quote-requests/:id/items/:itemId/variant`, also on a quote the customer already accepted; the price, the quantity and the status stay. With it they may move the validity date to a later one. The customer gets one message when the last variant is set (new e-mail template `quote_request_customer_variant_completed`).
- The quote replies carry `awaitingSeller` and, on each line, `needsVariant`.
- A new order in the admin asks for the variant of such a line.

**Closed sets that gain a member** (ruling D-307): code that switches over one of them without a default branch has to handle the new values.

| Set | New members |
| --- | --- |
| Basket line `unavailableReason` | `variant_required`, `variant_unavailable`, `awaiting_seller` |
| Dropped basket line, and `reason` of a line a seeded basket leaves out (`CartSeedUnorderableLine`) | `variant_required`, `variant_unavailable` |
| Reorder `unavailableItems[].reason` | `variant_required`, `variant_unavailable` |
| Shopping list `skipped[].reason` | `variant_required` (`variant_unavailable` was there) |
| Quote history entries | `variant_completed` |
| Quote events and notification changes | `variant-completed`, `variant_completed` |

`CatalogQuickSearchHit` gains the required `type`.

Issue #3558.
