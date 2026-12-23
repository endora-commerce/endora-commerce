---
"@endora-commerce/contracts": minor
---

New exports for quote accessory suggestions (`POST /api/v1/admin/quote-requests/accessory-suggestions`): `quoteAccessorySuggestionsRequestSchema` (strict; `productIds`, 1–`QUOTE_ACCESSORY_SUGGESTIONS_PRODUCTS_MAX` (200) ids, lower-cased at parse), `quoteAccessorySuggestionsSchema` (`{ suggestions: [{ product: { id, sku, name, slug }, suggestedBy }] }`), and the types `QuoteAccessorySuggestionsRequest` and `QuoteAccessorySuggestions`.
