---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-payments": minor
"@endora-commerce/mod-payment-methods": minor
---

After a return of an unpaid order, the buyer can pay what is left online (issue #3886). The button names the amount. An open payment of another amount is closed when the buyer starts the new one, and a payment made on its page is still recorded. The operator's retry takes the same amount. The rest can be paid in every order status but *Cancelled*, a final status of your own included.

A payment gateway has to declare it: `PaymentAdapter` has the new optional `takesAmountDue: true`, which says that the buyer is charged exactly the `amount` the adapter is given, and that the adapter reports the payment with its `paymentId`. Without it nothing changes, and the shop asks the customer to contact you. The *Payment methods* page has a short test for it.

The buyer's reads of one order have the new optional `restPayableOnline`, beside `amountDue`. `PAYMENT_AMOUNT_LOWERED` is now answered only when the rest cannot be paid online, and an order with nothing left to pay answers `PAYMENT_NOT_DUE`. The operator's retry asks to close an open attempt of another amount first.

`POST /api/v1/orders/:orderId/payments/retry` takes an optional `shownAmount`, the amount on the button. When more than that is left to pay, or the amount changed while the payment was being started, the new `PAYMENT_AMOUNT_CHANGED` is answered and no payment starts.

Several presses of *Pay again* at once open one new attempt, and none of them is refused with a 409 any more. This helps orders without a return too.

A storefront of your own shows the button for such an order when `restPayableOnline` is `true`, also when the order is completed; take the amount from `amountDue.due`, and send it as `shownAmount`.
