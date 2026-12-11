---
"@endora-commerce/mod-quote-requests": minor
---

`specs/209-quote-led-crm/`: *Submit again* (`quote_request.resubmit`) emits
`rfq.resubmitted.v1` once, after commit, naming the new request, its source and its
Organization. `rfq.created.v1` is still not emitted for it. Not offered to webhooks.
