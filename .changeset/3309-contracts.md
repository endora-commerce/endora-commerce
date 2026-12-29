---
"@endora-commerce/contracts": minor
---

**Breaking.** Placing an order from a quote has a new refusal, `422 QUOTE_PAYER_NOT_USABLE`, with `details.code` `mismatch`, `not_usable`, `not_permitted` or `choose_in_cart`. A client that places orders from quotes sends the payer the quote names, or none when the quote names the buyer; `quotePayer` of `POST /api/v1/orders/preview-total` says which.

New: `orderPreviewTotalResponseSchema.quotePayer`, `quotePayerRefusalSchema`, the type `QuotePayerRefusal`. The payer candidate kind `root` stays readable and is no longer answered: a head office without a payer link is not a candidate (#3309).
