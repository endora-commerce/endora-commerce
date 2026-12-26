---
'@endora-commerce/mod-quote-requests': minor
'@endora-commerce/contracts': minor
'@endora-commerce/mod-orders': patch
---

A quote shows each line at the VAT rate an order placed now would charge for its product, so the gross a customer accepts is the gross the order charges. Before, an open quote used one rate, that of a simple product, for every line. The agreed net prices do not change and nothing stored is rewritten, but the gross of an open or accepted quote that holds products at other rates changes on the quote page, in the administration panel and in the PDF.

In the API an open quote can now answer `taxRateStatus: 'mixed'`: `taxRate` is then `0` and each line carries its own rate. Until now only a quote that became an order did. A client that computes a gross as `total × (1 + taxRate)` must read the status first.

`@endora-commerce/contracts` gains `taxRatesByProductType` and `createProductTypeRateReader`, the one rule that placement, the order previews, the basket, the catalogue and quotes now share. `QuoteRequestsModuleOptions.resolveTaxRate` is replaced by `productTaxRates`.
