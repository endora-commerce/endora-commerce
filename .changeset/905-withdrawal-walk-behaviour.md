---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
---

Three fixes to the consumer's withdrawal (issue #905).

- *Record inbound shipment* asks for the tracking number in a dialog before anything is recorded. The number may be left out, and the dialog then says that the reimbursement deadline goes on waiting for the goods. One confirmation records one shipment.
- The customer's case read (`GET /api/v1/returns/:id`) and the answer of `POST /api/v1/returns/:id/cancel` carry the optional `customerCancellable`: whether the cancel route takes the case from the reader now, by its own rule.
- A consumer withdrawal is refunded to a credit-limit payment method only when the order was paid by a credit limit. Otherwise the settlement answers `422 RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE`, whatever consent is on record, and the settlement form does not offer it. Company returns and complaints are unchanged.
