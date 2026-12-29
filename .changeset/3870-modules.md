---
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-credit-limits': patch
'@endora-commerce/mod-currencies': patch
'@endora-commerce/mod-forms': patch
'@endora-commerce/mod-languages': patch
'@endora-commerce/mod-mfa': patch
'@endora-commerce/mod-price-lists': patch
'@endora-commerce/mod-promotions': patch
'@endora-commerce/mod-returns': patch
---

A value a path cannot name answers `400` or `404`, never `500` (issue #3870).

- `404`: an id that is not a UUID on a product's channel settings and values, a category's page content and an organization's credit limit and two-factor policy. A credit limit for an organization that does not exist answers the same. The two-factor policy of such an organization is no longer stored: it answers `404`, where it answered `200`.
- `400`: a language or currency code of another form than `en`, `en-GB` or `EUR` (`PUT`), and a display-mode override for a scope other than `organization`, `category` or `product`.
- An id that is not a UUID when coupons are switched on or off together changes none and answers `updated: 0`, as an unknown promotion does.
- Answers to a form whose id is not a UUID are refused with `409 FORM_NOT_ACCEPTING`, as for an unknown form, instead of `400`.
- The refund account of a return that does not exist answers `404` whatever number is sent.
