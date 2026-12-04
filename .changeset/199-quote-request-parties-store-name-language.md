---
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: the quote's sales channel is named in the reader's language** (`specs/199-quote-request-parties/`, FR-024).

`GET /api/v1/quote-requests/:id` (`salesChannelName`) and `409 RFQ_CHANNEL_MISMATCH` (`details.salesChannelName`) name the quote's sales channel in the language the reply is answered in, else in the channel's default language. Before, they always used the default language.

A failure to read the channel no longer fails the customer's quote detail: it is logged and `salesChannelName` is `null`.

The `409 RFQ_CHANNEL_MISMATCH` messages (en, pl) say "sales channel" (pl: "kanał sprzedaży"), not "store", in the words the storefront uses: "This quote was prepared for the “{salesChannelName}” sales channel, which has no online store to order from.", or, with no name, "…for a sales channel that has no online store to order from."
