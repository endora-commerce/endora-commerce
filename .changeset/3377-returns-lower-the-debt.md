---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-credit-limits': minor
'@endora-commerce/mod-orders': minor
'@endora-commerce/mod-returns': minor
---

**Breaking.** A return of an order bought on a credit limit first lowers what is still owed for the order (issue #3377). Before, store credit raised the granted limit by an amount nobody had paid, and a refund to the credit limit left the whole order owed.

- Settled as store credit, the return raises the limit only by the part the customer has paid. Refunded to the credit limit the order was bought on, only that part is left to pay out.
- A return that leaves nothing owed releases the reservation with the new reason `returned`. Marking the order as paid later releases only the rest. Each return case counts once.
- `CreditTopupPort` gains `lowerDebtFromReturn`; `CreditTopupInput` gains the required `owedOrderId`, and `CreditTopupResult` the required `lowered`. `OrderReturnContext` gains the required `owedOnCreditLimit`. A deployment that calls or replaces these ports passes and answers them.
- `ReturnCreditTopup` tells a credit from a refund (`resolution`) and says how much lowered the debt (`reservationLowered`).
- `credit_limit.adjusted.v1` is sent only when the granted limit rose.
- Returns settled before the upgrade are not changed.
