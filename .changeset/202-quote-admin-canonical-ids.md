---
"@endora-commerce/contracts": patch
---

`adminCreateQuoteRequestSchema` and `adminPatchQuoteRequestSchema` take their line ids (`productId`, `variantId`, and on a modify the line `id` and `splitFromId`) through `canonicalUuidSchema`, lower-cased at parse (`specs/202-product-visibility-rules/`). An operator's quote create or modify naming a product, a variant or a stored line in upper case answered `500`; it is now the same line as the lower-case spelling, checked and stored alike. The generated JSON Schema of these requests is unchanged.
