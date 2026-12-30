---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-invoices": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-payments": minor
"@endora-commerce/mod-related-payers": minor
"@endora-commerce/mod-returns": minor
---

An order whose returns lowered the amount to pay (issue #3765):

- An operator records on the order that the difference a customer paid above the lowered amount was returned: `POST /api/v1/admin/orders/:id/overpayment-returns` with `amount` and `returnedOn`, and `DELETE …/overpayment-returns/:returnId` to withdraw the record (`orders:write`). It lowers what is owed, and an invoice and the figures of the *refunded* mark count it once. `OrderAmountDue` gains `overpaymentReturned` and `overpaymentReturns` for the admin; a refusal is `409 ORDER_OVERPAYMENT_RETURN_REFUSED`. The return's page only says that a difference is owed and links to the order: `owedAfterPayment` of a return is `true` in place of the amounts.
- Once a return of the order was settled as paid for (`payment_received`), a later one cannot be settled with `amount_due_lowered`: `409 RETURN_PAYMENT_STATED_RECEIVED`. The settlement read answers `paymentStatedReceivedBy`.
- A refund of a later return that a person sends is no longer taken for a part of what the gateway gave back. `OrderReturnRefund` gains the optional `sentByHand`.
- Money a payment provider reported in an amount other than the one due is kept in a list, `providerDetails.settlementMismatches` (the last twenty), and shown when an order is marked as paid and when its return is settled. `providerDetails.settlementMismatch` stays the latest one. The order's reads for the admin and the settlement read gain `unmatchedPayments`.
- The organization that pays for the order sees the lowered amount on the order, and the cancellation e-mail gets the variable `order.amountDue`. A text you saved yourself does not show it until you add it.
- The panel shows the amount to pay only until the order is paid.
