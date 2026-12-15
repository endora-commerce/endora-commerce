---
"@endora-commerce/mod-quote-requests": patch
---

A buyer's quote request detail (`GET /api/v1/quote-requests/:id`) and its conversion to an order (`POST /api/v1/quote-requests/:id/convert-to-order`) are answered in the request's language for every language enabled on the Languages screen, not only English and Polish: the quote store's name, and the `409 RFQ_CHANNEL_MISMATCH` sentence that names it, are read in German for a German reader, following the order used for other operator-entered names.
