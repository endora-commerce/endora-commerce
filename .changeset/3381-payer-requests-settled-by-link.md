---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-related-payers': minor
---

Linking a buyer and a payer settles every other pending request between them, whichever side sent it and whether the link came from an acceptance, the operator or `relatedPayerWritePort`: it becomes `active` with the same link, an audit entry `related_payers.request.settle` and no further e-mail. A request or an invitation that names the sender's own tax ID is refused with `422 RELATED_PAYER_OWN_TAX_ID` (issue #3381).
