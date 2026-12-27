---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-invoices': minor
'@endora-commerce/mod-related-payers': minor
---

The e-mail with an invoice, or a corrective invoice, of an order paid by a related payer also goes to the payer: to its active members whose role holds *View orders we pay for*, one message each, with a link to the order among *Orders we pay for*. Somebody who is also the buyer gets one. It does not depend on the link's switch for order e-mails. `related_payers` publishes `paidOrderRecipientsPort` for it; with that module off, the buyer alone is written to, as before (issue #3387).
