---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: the customer's quote detail names its sales channel** (`specs/199-quote-request-parties/`, FR-024).

`@endora-commerce/contracts`: `quoteRequestSchema` gains an optional, nullable `salesChannelName`.

`@endora-commerce/mod-quote-requests`: `GET /api/v1/quote-requests/:id` (customer) carries `salesChannelName`, the name of the sales channel the quote is ordered in, as `409 RFQ_CHANNEL_MISMATCH` gives it (`null` when no channel is recorded or the channel has no name). A storefront can name that sales channel when a conversion is refused without putting the name in a URL. The customer reply still carries no `salesChannelId`.
