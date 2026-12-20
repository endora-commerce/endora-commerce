---
'@endora-commerce/mod-price-lists': patch
'@endora-commerce/contracts': patch
---

Issue #2598 — price books follow the administrator's language, whichever it is, rather than reducing every language but Polish to English.

- The price book grid's attribute and category line labels, and the order they set, are read in the admin language as requested (`de` reads German labels and falls back to English only where a record has no German text). Product lines keep the Global name, as since feature 174.
- The grid, the cell dialog, the price explainer, a product's base prices and the price history write a stored price with the admin language's decimal separator, as `Intl.NumberFormat` gives it (a comma in German or French, a point in English). `formatPriceCell` takes any language tag; the new `decimalSeparatorOf(language)` answers the separator. The CSV export and import keep their fixed `en` / `pl` format.
- `@endora-commerce/contracts`: `ADMIN_NAME_LANGUAGES`, `AdminNameLanguage` and `adminNameLanguage` are deprecated with no replacement — pass the admin language as it is. `price_lists` no longer calls them.
