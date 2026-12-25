---
"@endora-commerce/contracts": minor
---

**Breaking.** `OrderQuoteSourcePort` gains the required method `lockForSupersession({ quoteRequestId, tx })`, which answers `{ orderExists }`. An implementation or a test double of that port outside this repository no longer compiles until it has the method; a caller needs no change.

`QuoteRequestStatus` / `RfqStatus` gain the member `Superseded` (a quote replaced by a newer one
that was based on it). It is not in `OPEN_QUOTE_REQUEST_STATUSES`. A consumer that switches over
every status must add a branch: treat it as closed and final, like `Canceled`.

New shapes for a quote based on another one:

- `relatedQuoteSchema` / `RelatedQuote` (`{ id, businessId, status }`);
- `adminQuoteRequestDerivationDraftSchema` (the create screen's prefill), `adminSetBaseQuoteChoiceSchema`,
  `baseQuoteOnShareSchema` (`close` | `keep_open`);
- `adminCreateQuoteRequestSchema` accepts `baseQuoteRequestId`, `baseQuoteOnShare` and `items[].baseLineId`;
  the admin share body accepts `confirmedBaseQuoteStatus`;
- the admin quote reply gains `baseQuote`, `baseQuoteOutOfReach`, `baseQuoteOnShare`, `derivedQuotes`,
  `derivedQuotesOutOfReach` and `supersededAt`; the customer reply gains `baseQuote` and `derivedQuotes`,
  and history entries and customer events gain `relatedQuote`;
- history entry kinds `derived_quote_created` and `superseded`; event `rfq.superseded.v1`
  (`RFQ_SUPERSEDED_EVENT`); `rfq.created_by_admin.v1` gains optional `baseQuoteRequestId`;
- `superseded` in `BUILT_IN_QUOTE_TRIGGERS`, `QUOTE_REQUEST_STATUS_VALUES` and `quoteCommitmentRefusalSchema`;
- `OrderQuoteSourcePort.lockForSupersession({ quoteRequestId, tx })`;
- `QuoteRequestDetailSidebarZoneProps` (the sidebar zone's props with optional `baseQuoteRequestId`);
- error codes `RFQ_SUPERSEDED`, `RFQ_BASE_QUOTE_ACCEPTED`, `RFQ_BASE_QUOTE_ORGANIZATION_MISMATCH`,
  `RFQ_BASE_QUOTE_ORGANIZATION_FIXED`, `RFQ_BASE_QUOTE_CHOICE_UNAVAILABLE`.

`quoteCommitmentRefusalSchema` gains `superseded` without an `@extensible` marker. It is not a
contract-surface entry (`specs/conventions/contract-surface.md`): no port, hook data or outbox data reaches
it; it is the checkout preview reply's `quoteCommitmentRefusal`. An API client or a typed consumer that
switches over that value must add a branch for `superseded`: the quote was replaced by a newer one, order
from that one.
