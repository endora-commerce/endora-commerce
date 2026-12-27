---
"@endora-commerce/contracts": minor
---

For the automatic repeat of a tax-ID lookup the registry did not answer (#1878): an organization's `vatValidation` has an optional `retry` (next attempt, attempts made, their limit, and since when), a validation record's `origin` may be `retry`, and `VatValidator.validate` takes an optional `timeoutMs`. A client that lists the values of `origin` must accept the new one.
