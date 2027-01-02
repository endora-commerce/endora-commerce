---
"@endora-commerce/mod-payments": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-invoices": patch
---

An operator can close an online payment attempt that got no result, on the **Payment & invoices** tab of the order (`POST /api/v1/admin/orders/:id/payments/:paymentId/close`, permission `payments:write`). The buyer can then start a new payment. A payment reported for a closed attempt is still recorded.

When a payment arrives for an order that was already paid, cancelled or refunded, everybody with `payments:write` gets one notification. The order says how much came in, how much was to pay and how much is owed to the customer, until the extra payment is refunded or its return is recorded by hand.

A full refund of one payment no longer marks the order as refunded, or puts it on hold, while another payment of the order still holds its money.

One success that the return page and the webhook report at the same moment is taken once.

The migration adds the column `payments.closed_at` (#3807).
