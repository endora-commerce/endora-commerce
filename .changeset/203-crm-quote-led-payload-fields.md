---
"@endora-commerce/mod-crm": minor
---

`specs/203-quote-led-crm/` research R-13, FR-016: the Opportunity list, board, detail, analytics
drill-down, the document's Opportunity and the calendar name the quote an active quote's
Opportunity belongs to (`quoteRequest`, `quoteLed: true`) while quote-led mode is on and
`quote_requests` is present, and the payer Organization (`payerOrganization`) when there is one.
Every field is omitted when empty, so a classic Opportunity reads as before.
