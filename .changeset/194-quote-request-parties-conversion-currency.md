---
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-orders': patch
---

**Quote request parties: conversion on the quote's channel and the order currency guard** (`specs/194-quote-request-parties/`, T037 – T038, FR-024).

`@endora-commerce/mod-quote-requests`: `POST /api/v1/quote-requests/:id/convert-to-order` seeds the buyer's basket of the quote's sales channel (a quote recorded on no channel keeps the request's channel). When that channel is not the request's, `checkoutUrl` is the absolute checkout of its storefront; with no storefront address the conversion answers `409 RFQ_CHANNEL_MISMATCH` (`{ salesChannelId, salesChannelName }`) and writes nothing.

`@endora-commerce/mod-orders`: placing a basket made from a quote answers `409 ORDER_CURRENCY_MISMATCH` (`{ orderCurrency, lineCurrencies }`) when a line's currency differs from the order currency (the delivery method's), before totals and before stock is reserved. Other baskets are unchanged ([endora-commerce#2151](https://github.com/endora-commerce/endora-commerce/issues/2151)).
