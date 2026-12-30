---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-payments": minor
"@endora-commerce/mod-returns": minor
---

A refund that a person sends counts as given back from the moment an operator marks it as paid out, on an invoice, a proforma and in the figures of the *refunded* mark (issue #3819). For an order paid through a gateway it was counted nowhere; a bank transfer was counted from the settlement on, before the money went out. A refund settled before the platform recorded payouts counts as it did.

- `OrderReturnRefund` gains the optional `payout`: `due` or `paid_out`.
- `PaymentRecord` gains the optional `reportedOfPaidByHand`, given by `paymentReadPort.listByOrderId`: the part of `refundedAmount` that is the provider's report of a refund paid by hand. `refundedThroughPayments` and `refundsOutsidePayments` in the contracts count the same money once.
