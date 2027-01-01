---
"@endora-commerce/mod-crm": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/contracts": minor
---

In quote-led mode the CRM names a quote's opportunity "Quote #2" on the board, the organization and order panels, the calendar and the analytics, says that number once, and no longer shows the opportunity's own number beside it. The quote page's sales panel follows the quote without a reload after it is shared, changed, approved or cancelled. The `quote_request.detail.sidebar` admin zone hands its contributions the request's version as the optional `quoteRequestVersion`.
