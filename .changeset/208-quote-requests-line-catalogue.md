---
"@endora-commerce/mod-quote-requests": minor
---

Two admin routes answer the identification data of quote lines — product code (the variant's, else the product's), thumbnail (the product's primary image), the cells of the attributes configured in `quote_requests.line_attribute_columns` and the option of the `quote_requests.kind_attribute` attribute, in the admin's language:

- `GET /api/v1/admin/quote-requests/:id/line-catalog` (`rfqs:handle`): the saved quote's lines, after the same scoped load as `GET /api/v1/admin/quote-requests/:id` (a quote outside the administrator's reach answers 404);
- `POST /api/v1/admin/quote-requests/line-catalog` (`rfqs:handle` and `catalog:read`): lines not saved yet, 1–200 per request. The permissions are checked before the body, so an invalid body without `catalog:read` answers 403.

Both answer the `quoteLineCatalogSchema` shape. A yes/no cell prints the module bundle's `documentTexts.booleans.yes` / `.no` for the admin's language and the request's sales channel, as the quote PDF does. They are narrowed to the requesting administrator's product visibility (`product_visibility_rules`): a hidden product, a hidden variant of a visible product, and every line of a role without a visibility category answer the same neutral entry as an unknown, deleted or archived product. With `product_visibility_rules` off nothing is narrowed; while it is on and its rules cannot be read, both routes answer 5xx. The routes have no admin screen yet.

For code that composes the module itself: `QuoteRequestsModuleOptions` gains the required `lineCatalog`, and `QuoteLineVisibility` gains the required method `visibleLines(operator, lines)`; an implementation or a fake of either outside this repository must add it.
