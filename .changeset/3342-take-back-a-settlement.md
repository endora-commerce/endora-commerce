---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-credit-limits': minor
'@endora-commerce/mod-invoices': patch
'@endora-commerce/mod-payments': minor
'@endora-commerce/mod-returns': minor
---

**Breaking.** For a deployment that replaces or decorates `paymentRefundPort` or `creditTopupPort`: they gain the required `stateNotMadeCommand` and `restoreDebtFromReturnCommand`. Code that only calls the port changes nothing.

A started settlement whose refund nothing confirms can be taken back, and what the provider reports afterwards is not lost (issue #3342).

- `POST /api/v1/admin/returns/:id/refund-statement` with `outcome: 'not_made'` also takes an open return whose settlement was started and not finished. The statement, the debt given back and the decision that goes are one transaction; the return stays open and can be settled, rejected or cancelled. `closedCaseRefundSchema` adds `open`.
- A refund the provider reports after the statement that none was made is unconfirmed again and shown on the return page, on one settled another way too: `reportedAfterStatement` on `closedCaseRefundSchema` and `PaymentRefundRecordView`. It counts against the payment. A settlement as a refund that states nothing about it is refused with `RETURN_REFUND_STATEMENT_REFUSED` (`reported_after_statement`), and no gateway is asked.
- The return page warns when the provider reports more refunded on a payment than the platform's refunds explain, as after a refund paid twice: `excess` on both, and the outcome `settled`.
- `paymentRefundPort.stateNotMadeCommand` and `creditTopupPort.restoreDebtFromReturnCommand` answer a Command (`SettlementChildCommand`) for `returns` to run as a child of its own. What to write in a replaced port: the write that `stateNotMade` or `restoreDebtFromReturn` does, as a Command on the transaction it is given; `stateNotMadeCommand` answers `null` when no refund is recorded under the key, and also takes a refund already known not to have been made: it keeps the statement and answers `true`. A decorator forwards the call with all its arguments, `statement` included: without it nothing records who stated it and why. A replaced `paymentRefundRecordReadPort` that leaves out the optional `reportedAfterStatement` and `excess` compiles, and the return page then gives neither warning.
- The documentation says to finish started settlements before uninstalling `payments`, `invoices` or `credit_limits`, and never to use `--hard` while one is started.
