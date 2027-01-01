---
"@endora-commerce/admin-kit": minor
---

`formatMoney(amount, currency, language, options?)` writes an amount in the language it is given, and a negative one with `−` in front in every language. New `formatNumber(value, language, digits?)` for counts and `formatPercent(share, language)` for rates. `formatMoney` without a language is deprecated: it still follows the currency (`1234,56 zł` in an English panel), and will be removed in a later release. Pass the admin UI language (`useTranslationContext().language`) (#3882).
