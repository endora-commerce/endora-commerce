---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-orders": patch
"@endora-commerce/mod-returns": minor
---

An order bought on a credit limit, returned in part before its VAT invoice and then paid, is invoiced with what the customer paid (issue #3764). The invoice stated the full total as paid. The figures of the *refunded* mark count the same way.

- `OrderReturnRefund` gains the optional `creditDebtLowered`: the part of `amount` that lowered a debt on a credit limit. A sum of the refunds of your own must leave it out; `amountGivenBack` in the contracts gives the rest.
- On a return whose settlement was started and not finished, focus moves to the form with *Settle again with other choices*, and back to the started settlement with *Back to the started settlement*.
