---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-related-payers": minor
---

The products on a customer's order link to their product pages again. The storefront linked an order's lines by the product's id, and the product page answers such an address with *not found*.

Every line of `GET /api/v1/orders/:id` and `GET /api/v1/account/paid-orders/:id` now carries `productSlug`: the product's URL key on the sales channel and in the language of the request. It is `null` when the product cannot be opened there, because it was deleted, switched off, is not in the channel or is not offered to this customer; the storefront then shows the name without a link. The field is optional in `orderItemSchema` and absent on the order lists, the admin and the external API.

`PaidOrderReadPort.find` takes an optional third argument, `reader`, which asks for the field. An implementation that does not know it stays valid.
