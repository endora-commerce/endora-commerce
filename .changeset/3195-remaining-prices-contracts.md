---
'@endora-commerce/contracts': minor
---

`createBuyerTaxRateReader`: the rule of `createProductTaxRateResolver` for a request that asks more than
once; it reads the buyer's tax profile once. A product of a comparison carries the optional
`priceDisplayMode` and `vatRate`, and an up-sell of the basket the optional `priceVariesByVariant`.
