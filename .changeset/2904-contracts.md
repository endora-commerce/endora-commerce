---
"@endora-commerce/contracts": minor
---

**Breaking.** `409 ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED` has two new values of `details.code`: `payment_not_refunded` and `payment_refund_recorded`. Only the new `DELETE /api/v1/admin/orders/:id/refund-mark` answers them. Code that switches over `OrderPaymentStatusRefusalDetails['code']` exhaustively adds the two cases.

New: `orderRefundMarkSchema` and the type `OrderRefundMark`, the figures behind an order's *refunded* mark; `refundsOutsidePayments(refunds, paymentKind)`, what settled returns gave back outside `payments` (#2904).
