---
"@endora-commerce/contracts": minor
---

`QuoteRequestStatus` and `RfqStatus`, the status of a quote request in process and over HTTP, are marked
`@extensible`. Their six members are unchanged. A later release adds a final status for a quote that a
newer quote replaces, so a consumer that switches over either type should keep a default branch now:

- *unknown values: treat it as closed, neither open nor orderable.*

Do not offer accepting, editing or ordering a quote whose status you do not know, and do not count it as
open. `OPEN_QUOTE_REQUEST_STATUSES` stays the list of the open ones.
