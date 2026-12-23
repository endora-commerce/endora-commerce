---
"@endora-commerce/contracts": minor
---

New exports for the quote line catalogue (`/api/v1/admin/quote-requests/line-catalog` and `/api/v1/admin/quote-requests/:id/line-catalog`): `quoteLineCatalogRequestSchema` (strict; `salesChannelId?`, `lines: [{ productId, variantId | null }]`, 1–`QUOTE_LINE_CATALOG_LINES_MAX` (200), ids lower-cased at parse), `quoteLineCatalogSchema` (`columns`, nullable `kind`, `entries`), `quoteLineCatalogEntrySchema`, `QUOTE_LINE_CATALOG_NEUTRAL_ENTRY` (the frozen entry answered for an unknown, deleted, archived or hidden line), `quoteLineCatalogKey(productId, variantId)` (the `entries` key, `${productId}:${variantId ?? '-'}`), and the types `QuoteLineCatalog`, `QuoteLineCatalogEntry`, `QuoteLineCatalogRequest`.
