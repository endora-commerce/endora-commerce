---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-invoices": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-payments": minor
"@endora-commerce/mod-returns": minor
---

**Breaking.** A return of an order with no recorded payment (*awaiting payment* or *failed*) is no longer paid out without asking (issue #3757). `POST /api/v1/admin/returns/:id/settlement` refuses its settlement as a refund or a credit with `422 RETURN_PAYMENT_NOT_RECORDED` until the request says `paymentNotRecorded`:

- `amount_due_lowered` (a refund only): nothing is paid out, and what the customer has to pay for the order goes down by the amount settled. It is refused with damages withheld (`422 RETURN_DAMAGES_WITHOUT_PAYOUT`), and when the order has been paid since (`409 RETURN_PAYMENT_RECORDED`).
- `payment_received`: the money did arrive, so it is refunded or credited as before. The order is not marked as paid by it. Ignored on an order whose payment is recorded.

The settlement read answers `paymentNotRecorded: true` for such an order, and the return's page in the panel offers the choice. An order on a credit limit, a paid order and cases settled before are not affected.

- An order carries `amountDue` (`lowered`, `due`, and for the admin `overpaid`, when a payment still took the full total), a return `amountDueLowered` and, for the admin, `owedAfterPayment`. `OrderReturnRefund` gains `amountDueLowered`, and `OrderReturnContext` gains the optional `paymentRecorded`.
- `orders` publishes `orderAmountDueReadPort`, and `orderPaymentStatusLockPort` in `@endora-commerce/mod-orders/ports`.
- An invoice and the figures of the *refunded* mark count such a return as less received, never as a refund. A sum of `OrderReturnRefund.amount` of your own must leave out the rows with `amountDueLowered`; `totalLessLowered` in the contracts gives what an order marked as paid received.
- A payment reported for the lowered amount is applied, and the payment then holds that amount. A report of the first amount is still applied. Any other amount is a mismatch, whose `expectedAmount` is the lowered one.
- A started settlement that pays nothing out can be replaced by other choices, because no money has moved.
- A new payment of such an order is refused with `409 PAYMENT_AMOUNT_LOWERED`, because it would take the full total.
- The settlement e-mails get the variable `amountDueLowered`. A text you saved yourself does not show it until you add it.
