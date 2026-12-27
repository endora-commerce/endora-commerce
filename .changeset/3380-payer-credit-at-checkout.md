---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-related-payers': minor
---

`GET /api/v1/checkout/payers` answers `creditCurrency` beside `creditAvailable`. The storefront's checkout compares the payer's credit with the total and stops an order it does not cover before it is sent, as it does with the buyer's own limit (issue #3380).
