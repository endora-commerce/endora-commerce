---
"@endora-commerce/mod-analytics": patch
"@endora-commerce/mod-carts": patch
"@endora-commerce/mod-catalog": patch
"@endora-commerce/mod-credit-limits": patch
"@endora-commerce/mod-crm": patch
"@endora-commerce/mod-customers": patch
"@endora-commerce/mod-delivery-methods": patch
"@endora-commerce/mod-i18n": patch
"@endora-commerce/mod-inventory": patch
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-payments": patch
"@endora-commerce/mod-projects": patch
"@endora-commerce/mod-promotions": patch
"@endora-commerce/mod-quote-requests": patch
"@endora-commerce/mod-returns": patch
"@endora-commerce/mod-taxes": patch
---

The panel writes every amount, count and rate in its own language: `PLN 1,234.56` in English, `1234,56 zł` in Polish, on the quote request screens too. It used to follow the currency, the browser or the screen. A tax rate shows no trailing zero and keeps its decimals (`23%`, `5.5%`). Fields, exports and the API are unchanged (#3882).

The history of a quote request writes each price with its currency (`PLN 110.00 → PLN 105.00`), and the difference from the reference price reads `−16.67%`. In the `core` bundle, `rfq.detail.history.change.line_agreed_unit_price` and `rfq.detail.history.change.line_proposed_unit_price` no longer have the `{currency}` placeholder: `{before}` and `{after}` carry it. An override that still has `{currency}` keeps working; there it is empty. `rfq.detail.history.money` is no longer used and is gone.
