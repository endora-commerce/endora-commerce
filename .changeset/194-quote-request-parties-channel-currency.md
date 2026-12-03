---
'@endora-commerce/mod-quote-requests': patch
---

**Quote request parties: the create screen shows each channel's currency** (`specs/194-quote-request-parties/`, T044, FR-021).

The admin quote request create screen shows the currency beside each sales channel, from the option's `defaultCurrency` (issue #2001), and under the field the currency the quote will be priced in. Without `defaultCurrency` it shows the channel code alone, as before.
