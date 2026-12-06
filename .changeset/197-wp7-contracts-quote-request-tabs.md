---
"@endora-commerce/contracts": minor
---

The quote request detail becomes a record-tab host: a module may add a whole tab to its strip
(`specs/197-universal-record-tabs/`, WP-7). Additive; nothing is renamed or removed.

- `AdminZoneNameSchema` and `RECORD_TAB_ZONE_NAMES` gain `quote_request.detail.tabs`. Contribute to
  it with `recordTabComponent('quote_request.detail.tabs', …)` from `@endora-commerce/admin-kit`.
- Its props in `AdminZonePropsMap` reuse `QuoteRequestDetailZoneProps`: `quoteRequestId` and
  nothing else.
- `RECORD_TAB_HOSTS` gains `quote_request.detail.tabs`: host `quote_requests`, reserved ids
  `overview`, `modify` and `history`; default tab `overview`; no save session. A contributed tab
  claiming one of them is not drawn.
- `RecordTabZoneName` widens to include `quote_request.detail.tabs`. Code that switches
  exhaustively over it gains a case.
