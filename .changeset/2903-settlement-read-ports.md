---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-payments': minor
'@endora-commerce/mod-credit-limits': minor
'@endora-commerce/mod-invoices': minor
---

Issue #2903: three new read ports answer what an unfinished return settlement did before it stopped. Nothing resolves them yet; the settlement that does follows. No existing port changes.

- `paymentRefundRecordReadPort` (`payments`): the gateway refund asked for under an idempotency key, with its amount and state. `pending` means that the gateway's answer is unknown. No record does not mean no refund: an offline order's refund is recorded by the return only.
- `creditTopupReadPort` (`credit_limits`): the credit a return case's settlement gave, whichever Organization received it.
- `issuedCorrectionReadPort` (`invoices`): the corrective invoice issued under an idempotency key, with the units and the gross amount it credits on each line.
