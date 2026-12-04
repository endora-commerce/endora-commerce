---
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-i18n': patch
---

**Quote request parties: the create screen shows each channel's currency** (`specs/199-quote-request-parties/`, T044, FR-021).

`@endora-commerce/mod-quote-requests`: the admin quote request create screen shows the currency beside each sales channel, from the option's `defaultCurrency` (issue #2001), and under the field the currency the quote will be priced in. Without `defaultCurrency` it shows the channel code alone, as before.

`@endora-commerce/mod-i18n`: adds `rfqCreate.channelOption` and `rfqCreate.hint.salesChannelCurrency` (English and Polish).
