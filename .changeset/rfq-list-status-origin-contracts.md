---
"@endora-commerce/contracts": minor
---

New: `quoteRequestSourceSchema`, `QUOTE_REQUEST_SOURCES` and the type `QuoteRequestSource` (`admin` | `customer`) — who made a quote request. `adminQuoteRequestListQuerySchema` takes an optional `source` filter, and `quoteRequestSummarySchema` an optional `source` field, which the admin list answers on every row.
