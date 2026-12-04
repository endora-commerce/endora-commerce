---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-quote-requests': patch
'@endora-commerce/mod-orders': patch
'@endora-commerce/mod-i18n': patch
---

**Quote request parties: the contract vocabulary** (`specs/199-quote-request-parties/`). A quote request is gaining a stored payer, an explicit branch and contact, and a stored document currency. This release publishes the shapes; the routes and rules that use them follow.

`@endora-commerce/contracts` (all additive; a reply written before it still parses):

- **Admin create:** `adminCreateQuoteRequestSchema` takes an optional `payerOrganizationId`. `QuoteRequestCommandPort.create` documents the same field and its one difference from the route: with several payer links and none named, the port creates the draft with an empty payer instead of refusing.
- **Change parties:** `adminChangeQuoteRequestPartiesSchema` (strict, at least one of `customerAccountId`, `organizationId`, `payerOrganizationId`) and the type `AdminChangeQuoteRequestParties`.
- **Party candidates:** `adminQuoteRequestPartyCandidatesQuerySchema`, `adminQuoteRequestPartyCandidatesResponseSchema` and `quoteRequestContactEligibilitySchema`.
- **Branch search:** `adminQuoteRequestBranchSearchQuerySchema` and `adminQuoteRequestBranchSearchResponseSchema`.
- **Detail replies:** `quoteRequestSchema` gains optional `currency` and `parties` (`quoteRequestPartiesSchema`, with `quoteRequestPayerKindSchema`, `quoteRequestContactRoleSchema`, `quoteRequestContactStatusSchema` and `quoteRequestPayerChangeableSchema`).
- **Admin list:** the query takes `payerOrganizationId`, `customerAccountId` and `currency`; the row gains `payerOrganizationId`, `payerName` and `contactDisplayName`.
- **History:** the event types `'parties-changed'` and `'parties-filled'`, and the entry kinds `parties_changed` and `parties_filled`.
- **Related payers:** the record type `LinkedPayer`.
- **Error codes:** `ERROR_CODES.RFQ_PAYER_REQUIRED`, `RFQ_PAYER_NOT_CANDIDATE`, `RFQ_PARTY_CHANGE_NOT_ALLOWED`, `RFQ_CHANNEL_MISMATCH` and `ORDER_CURRENCY_MISMATCH`. `RFQ_SHARE_CUSTOMER_UNAVAILABLE` documents the new token `no_rollup`.

`@endora-commerce/mod-quote-requests` and `@endora-commerce/mod-orders` declare the new codes with an English and a Polish sentence for each code and token. `@endora-commerce/mod-i18n` adds the Admin UI history labels for the two new entries.
