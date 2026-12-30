---
'@endora-commerce/contracts': minor
---

`languageCodeParamsSchema` and `currencyCodeParamsSchema`: the code in the path of `PUT /api/v1/admin/languages/:code` and `PUT /api/v1/admin/currencies/:code` (issue #3870). `scopeVersionTokenSchema` refuses text that is no number instead of throwing on it.
