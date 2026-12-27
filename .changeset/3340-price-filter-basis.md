---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-price-lists': minor
'@endora-commerce/mod-catalog': minor
---

The storefront's price filter compares the prices the cards show (issue #3340). On a shop that shows gross prices, "from 100 to 200" now keeps the products whose gross price is in the range, and the filter is headed "Gross price". It used to compare the net prices under them. **A saved or shared link with a price range finds other products there**, because its two numbers are now read as gross. A shop that shows net prices, or both, compares net prices as before.

- `GET /api/v1/catalog/products`, `/product-count` and `/filters` take `priceBasis`: `displayed` compares the prices the caller is shown, gross at each product's own VAT rate where the shop shows gross ones only; `net` compares net ones. **Without the parameter the two bounds compare net prices, as they did**, so a storefront of your own changes nothing until it sends `priceBasis=displayed`. Another value is refused with `400 VALIDATION_FAILED`.
- The list names the basis in `capabilities.priceRangeBasis` (`net` or `gross`), with and without a range, so a page can label its fields.
- `productPricedWithinCondition` takes an optional `grossAtRate` in `amountRange`. An implementation of your own has to compare gross prices at that rate, or answer `null`.
