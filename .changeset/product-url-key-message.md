---
"@endora-commerce/mod-catalog": patch
---

The product editor refuses a URL key outside the key grammar (lower-case letters a–z, digits and hyphens) on the key's field, in the operator's language, saying what is allowed, before the save is sent. A `400 VALIDATION_FAILED` answer for `changes.urlKey` is shown on the same field instead of the generic "Request failed validation." alone. The key grammar is unchanged.
