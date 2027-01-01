---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-payments": minor
"@endora-commerce/mod-payment-methods": minor
---

After a return of an unpaid order, the buyer can pay what is left online (issue #3886). The button names the amount. An open payment of another amount is closed when the buyer starts the new one, and a payment made on its page is still recorded. The operator's retry takes the same amount.

A payment gateway has to declare it: `PaymentAdapter` has the new optional `takesAmountDue: true`, which says that the buyer is charged exactly the `amount` the adapter is given. Without it nothing changes, and the shop asks the customer to contact you. The *Payment methods* page has a short test for it.

The buyer's reads of one order have the new optional `restPayableOnline`, beside `amountDue`. `PAYMENT_AMOUNT_LOWERED` is now answered only when the rest cannot be paid online, and an order with nothing left to pay answers `PAYMENT_NOT_DUE`.

An order that several presses of the button reach at once gets one new attempt, and every press answers with it.

A storefront of your own shows the button for such an order when `restPayableOnline` is `true`, also when the order is completed; take the amount from `amountDue.due`.
