---
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-payments": minor
---

An order whose total is 0 is paid when it is placed, with every payment method (#3575). Its payment row is opened as `paid` with an amount of 0, the order stands at the method's `statusOnSuccess` when the lifecycle leads there from `statusOnPending`, no credit is reserved, and `PaymentAdapter.onStorefrontOrderCreated` is not called for it. `order.status_changed.v1` and `payment.received.v1` are emitted after the commit, so a subscriber of `payment.received.v1` can now meet a payment of 0. The payment-status e-mail is not sent for it.

`PaymentPlacementApplyPort.openForOrder` takes an optional `settled`: `true` opens the row as paid. A module that provides `paymentPlacementApplyPort` itself has to follow it.
