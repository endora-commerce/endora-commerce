---
'@endora-commerce/contracts': minor
---

`urlKeyTakenDetailsSchema` also describes a product that cannot join a sales channel (`code`, `key`, `language`, `channel`, `product`, and `kind` and `claimLanguageCode` of a conflict). A bulk edit's product result has the reason `url_key_taken` with `details.urlKeyConflicts`. New error code `PRODUCT_URL_KEYS_BUSY` (409, retryable).
