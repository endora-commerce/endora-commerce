---
'@endora-commerce/mod-quote-requests': patch
---

The quote request PDF links a line's product page only when the quote's organization can open that page on the quote's sales channel, in the scope language of the layout. A line whose product is archived, switched off in that language, outside its publication window or outside the organization's audience keeps its name, SKU and attributes and prints no link. The document's module page now says the link opens in the layout's language only when the channel offers it, otherwise in the channel's default language.
