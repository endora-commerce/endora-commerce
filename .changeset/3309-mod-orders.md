---
"@endora-commerce/mod-orders": minor
---

**Breaking.** An order placed from a quote is paid by the payer the quote names. An order naming another payer, or none, is refused with `422 QUOTE_PAYER_NOT_USABLE`, and so is every order whose quote names a payer that cannot pay any more: its payer link is gone, it is a head office named without a link, or *Related payers* is off. A quote that names no payer is ordered as before. The checkout preview answers the payer as `quotePayer` (#3309).
