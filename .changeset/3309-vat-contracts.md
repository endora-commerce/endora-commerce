---
"@endora-commerce/contracts": minor
---

`ProductTaxRateResolver` and `createBuyerTaxRateReader` take an optional `country`, the one the purchase is billed to; without it the Organization's registered country counts, as before (#3309).
