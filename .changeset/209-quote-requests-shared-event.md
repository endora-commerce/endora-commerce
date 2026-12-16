---
"@endora-commerce/mod-quote-requests": minor
---

`specs/209-quote-led-crm/`:

- The operator's share (`quote_request.share`, also *Create and share*) emits `rfq.shared.v1`
  once, after commit. A refused or vetoed share emits nothing. Not offered to webhooks.
- `quoteRequestReadPort` records carry `sharedAt` (when an operator shared the quote) and
  `canceledBy` (`customer` or `admin`, from the cancellation's history entry; `null` while not
  cancelled).
