---
'@endora-commerce/contracts': minor
---

The customer quote list's sections (spec 225). New exports: `CUSTOMER_QUOTE_REQUEST_SECTIONS` (`'current' | 'closed'`) with its type `CustomerQuoteRequestSection`; `CLOSED_SECTION_QUOTE_REQUEST_STATUSES` (`Canceled`, `Expired`, `Superseded` — *current* is every other status, a status added later included); `customerQuoteRequestListQuerySchema` (`{ section?: CustomerQuoteRequestSection }`, not strict); `customerQuoteRequestSectionCountsSchema` (`{ current, closed }`, non-negative integers); and `customerQuoteRequestListResponseSchema` (`{ data, pagination, counts? }`, `counts` present exactly when a `section` was asked for), with their inferred types. No existing type changes.
