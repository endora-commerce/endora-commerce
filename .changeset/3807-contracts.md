---
"@endora-commerce/contracts": minor
---

**Breaking.** `OrderAmountDueReadPort` has a new required method, `findSecondPayment(orderId)`: what came in, what was to pay and what is owed for an order that more than one payment paid, or `null`. A class or a test double that implements the whole port needs it; `null` keeps the earlier behaviour. Also new: `orderSecondPaymentSchema`, the optional `secondPayment` of an order in admin replies, the optional `receivedAfterRefund` of a `PaymentRecord`, and the error codes `PAYMENT_ATTEMPT_ENDED` and `PAYMENT_ATTEMPT_NOT_AT_GATEWAY` (#3807).
