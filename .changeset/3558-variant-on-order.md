---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-carts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-quote-requests': minor
---

An order line of a product sold in variants names the variant that was ordered, in the shop, in the admin, in the confirmation e-mail, on the invoice and in a return.

- `variantSnapshot` of an order line, until now always `null`, holds the `{ sku, label }` the variant had when the order was placed, for example `Colour: Red · Size: M`. `productSnapshot.sku` stays the product's.
- The details of one order answer `variantCurrent` on a line placed before: the SKU and the label the variant has today, or `null` when it was deleted.
- A cart line and a line of an organization's cart answer `variantSku` and `variantLabel`.
- The name of an invoice line and of a return line ends with the variant's label. In the order confirmation e-mail the name of a line ends with it too, and its SKU is the variant's.
- A quote line's `variantLabel` holds the names of the attributes and options, `Colour: Red`, instead of their keys, `color=red`. Lines stored before keep theirs.
- An implementation of the port `CatalogProductReadPort` in an overlay adds the method `describeVariants(variantIds, languages)`.

Issue #3558.
