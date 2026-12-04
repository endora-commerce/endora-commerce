---
'@endora-commerce/mod-quote-requests': minor
'@endora-commerce/mod-orders': minor
---

**Quote request parties: conversion on the quote's channel and the order currency guard** (`specs/199-quote-request-parties/`, T037 – T038, FR-024).

`@endora-commerce/mod-quote-requests`: `POST /api/v1/quote-requests/:id/convert-to-order` seeds the buyer's basket of the quote's sales channel (a quote recorded on no channel keeps the request's channel). When that channel is not the request's, `checkoutUrl` is the absolute checkout on that channel's own `sales_channels.storefront_url`; `STOREFRONT_BASE_URL` is not used for it. A storefront that passes `checkoutUrl` to its own router must accept a full address. The URL must be an `https://` origin (`http://` outside production), with no user name, path, query or fragment; a channel with no such URL answers `409 RFQ_CHANNEL_MISMATCH` (`{ salesChannelId, salesChannelName }`, or token `unnamed` with `salesChannelName: null` for a channel with no name) and writes nothing. To keep cross-channel conversion working, set each channel's **Storefront URL**. On the request's own channel, `checkoutUrl` stays relative.

`@endora-commerce/mod-orders`: `POST /api/v1/orders` for a basket made from a quote answers `409 ORDER_CURRENCY_MISMATCH` (`{ orderCurrency, lineCurrencies }`) when a line's currency differs from the order currency (the delivery method's), before totals and before stock is reserved. A basket counts as made from a quote when it is marked so or any of its lines names the quote it was agreed on. Other baskets are unchanged ([endora-commerce#2151](https://github.com/endora-commerce/endora-commerce/issues/2151)).
