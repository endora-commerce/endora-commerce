---
"@endora-commerce/mod-quote-requests": minor
---

Sharing a quote based on another one closes the base as `Superseded` in the same transaction, when its
choice is *close* (the default for an open base) and the base is open, of the same Organization and in the
administrator's reach. `PUT /api/v1/admin/quote-requests/:id/base-quote-choice` changes the choice on an
unshared draft (`If-Match`). An `Approved` base is closed only when the share body's
`confirmedBaseQuoteStatus` says `Approved`, else `409 RFQ_BASE_QUOTE_ACCEPTED`: an API client that shares
such a quote must send it. A base an Order already names counts as completed and is not closed. Once
shared, a quote's `baseQuoteOnShare` says what its share did: `close` only when it closed the base,
`keep_open` when it left open a base it could have closed (open, of the same Organization, in the
administrator's reach), `null` otherwise.

A `Superseded` quote is final: accept, reject, the customer's edit, modify, share, approve, cancel, a change
of parties, the PDF send and both baskets answer `409 RFQ_SUPERSEDED`; the expiry sweep, the completion
reactor and the parties fill leave it alone. The closure announces `rfq.superseded.v1` after commit (not
offered to webhooks) and writes no notification. The PDF send no longer holds the quote's row lock while
mail is sent.
