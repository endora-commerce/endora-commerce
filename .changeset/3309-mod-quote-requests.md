---
"@endora-commerce/mod-quote-requests": minor
---

**Breaking.** A head office without a payer link is no longer offered or preset as the payer of a branch's quote: a branch without a payer link pays for itself, as on any order. `GET /api/v1/admin/quote-requests/party-candidates` no longer answers the kind `root`, and naming such a head office is refused with `422 RFQ_PAYER_NOT_CANDIDATE`. A shop whose head office pays for its branches adds payer links in *Related payers*.

A quote already sent to a customer keeps its payer. Where that is a head office without a link, its order is stopped until a payer link is added or a new quote is made with the right payer. Find such quotes with the payer filter of the quote list.

The quote says that the VAT on the order may change with the billing address or the payer: on the customer page, on the admin detail and in the built-in PDF layout. An own PDF template keeps its text (#3309).
