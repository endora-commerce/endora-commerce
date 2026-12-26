---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-payments': minor
'@endora-commerce/mod-returns': minor
---

A gateway refund nothing confirms counts against its payment until somebody confirms the outcome, one an earlier version stored as failed included (issue #3419).

- **Change of behaviour:** a later refund of the same payment can be refused `422 PAYMENT_REFUND_EXCEEDS_REMAINING` where it was let through. The refusal lists the returns to look at in `unconfirmedKeys`, and the return page links them.
- On a return that has ended, an operator states once, with a reason, whether such a refund was made: `GET` and `POST /api/v1/admin/returns/:id/refund-statement` (`closedCaseRefundSchema`, `closedCaseRefundStatementRequestSchema`).
- `paymentRefundPort.stateMade` and `stateNotMade` take an optional reason; `PaymentRefundRecordView` adds `askedAt`, `statement` and `reportedOnOtherPayments`, the last also in `refundUnconfirmedSchema`.
- `paymentRefundPort.eraseStatementReasons` clears those reasons; `returns` calls it when a customer's data is erased (Command `payment.erase_refund_statement_reason`).
- `RETURN_REFUND_STATEMENT_REFUSED` adds the codes `case_open`, `before_request` and `already_stated`.
