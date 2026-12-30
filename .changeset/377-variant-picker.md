---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': minor
'@endora-commerce/mod-inventory': minor
---

A buyer chooses a variant by its attributes. The product page shows a group of options for each variant attribute, with its label in the language of the page, above the buttons to buy. Until the choice is complete it shows the lowest price the choice leaves; then the price, the stock, the SKU and "notify me" are the variant's. It works without JavaScript.

- `GET /api/v1/catalog/products/:slug` answers `variantAxes`, the attributes with the values that are offered, and for each variant its `values` and the `price` this buyer pays, `null` when prices are not shown.
- `GET /api/v1/storefront/inventory/stock/:id` answers `variants` when every variant has its own stock.
- A grouped product and a bundle answer `variantAxes` and `values` for a member that is sold in variants, too. The shop names variants by the labels of their attributes and values, or by the SKU, and no longer by keys and stored values.
- The structured data of the page says of a chosen variant whether that variant is available.

Part of #377.
