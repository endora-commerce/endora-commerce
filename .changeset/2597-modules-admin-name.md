---
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-meta-ads": patch
"@endora-commerce/mod-google-analytics": patch
"@endora-commerce/mod-linkedin-ads": patch
"@endora-commerce/mod-i18n": patch
"@endora-commerce/mod-price-lists": patch
"@endora-commerce/mod-forms": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-product-feeds": patch
---

Admin screens name categories, products, attributes and sales channels in the admin language, any enabled one, through the kit's `useAdminName()`. A German admin used to see English names, and a channel named only in another language showed its first name or its code.

- `catalog`: the category tree, the category editor's parent list, and the category and product content screens. A content screen opens on the tab of the admin language when a channel offers it. While the channels cannot be read, the fallback field is a stored code of the admin language, else the canonical tag English and Polish names have always been keyed by (`en-US`, `pl-PL`), else the admin language itself (`de`).
- `meta_ads`, `google_analytics`, `linkedin_ads`: the channel column and the channel select. `salesChannelLabel` takes the `useAdminName()` picker in place of the language.
- `_i18n`: the translation editor's channel names. `listSalesChannelNames` takes the `useAdminName()` picker in place of the language.
- `price_lists`: `useLocalizedName` calls `useAdminName()`.
- `forms`: the entry's channel name. `quote_requests`: the channel choice on the new quote request screen. `product_feeds`: the category and attribute names in the feed criteria.
