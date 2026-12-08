---
"@endora-commerce/mod-quote-requests": minor
---

`specs/203-quote-led-crm/`: `quote_request.change_parties` and `quote_request.fill_parties` emit
`rfq.parties_changed.v1` (what changed: `contact`, `branch`, `payer`; the Organization before and
after), and `quote_request.assign` — also as a child of a buyer create — emits `rfq.assigned.v1`
(the assignee before and after). Once, after commit, ids only; nothing for a no-op or a refused
write. In-process only: neither is offered to webhooks.
