---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-payments': minor
'@endora-commerce/mod-returns': minor
---

**Breaking.** For a deployment that replaces or decorates `paymentRefundPort`: `PaymentRefundPort` gains the required `eraseStatementReasons(idempotencyKeys)`. Code that only calls the port changes nothing. A decorator also has to pass on the new arguments of `stateMade` (`reason`) and `stateNotMade` (`statement`): one with the old signatures still compiles, and frees the money with no record of who said so and why.

A gateway refund nothing confirms counts against its payment until somebody confirms the outcome, one an earlier version stored as failed included (issue #3419).

- **Change of behaviour:** a later refund of the same payment can be refused `422 PAYMENT_REFUND_EXCEEDS_REMAINING` where it was let through. The refusal lists the returns to look at in `unconfirmedKeys`, and the return page links them.
- On a return that has ended, an operator states once, with a reason, whether such a refund was made: `GET` and `POST /api/v1/admin/returns/:id/refund-statement` (`closedCaseRefundSchema`, `closedCaseRefundStatementRequestSchema`).
- `paymentRefundPort.stateMade` and `stateNotMade` take an optional reason. With it, `stateNotMade` takes `despiteReported`, the unexplained amount the operator saw reported, and answers `false` when the provider reports another one by then; `PaymentRefundRecordView` adds `askedAt`, `statement` and `reportedOnOtherPayments`, the last also in `refundUnconfirmedSchema`.
- `paymentRefundPort.eraseStatementReasons` clears those reasons; `returns` calls it when a customer's data is erased (Command `payment.erase_refund_statement_reason`). What to write in a replaced port: clear the reasons kept under these keys and answer how many were cleared; a port that keeps none answers `0`. A decorator forwards the call. The new members of `PaymentRefundRecordView` are optional: a replaced `paymentRefundRecordReadPort` without `statement` shows no statement on the return, and without `askedAt` a refund's date is not checked against the day it was asked for (`before_request`).
- `RETURN_REFUND_STATEMENT_REFUSED` adds the codes `case_open`, `before_request` and `already_stated`.
