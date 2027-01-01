---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-payments": minor
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-i18n": patch
---

An order that was marked as paid by hand and then paid through the gateway says so, on the **Overview** and **Payment & invoices** tabs. It names the gateway's amount and calls nothing owed, because the mark holds no amount.

An operator who returned that payment another way records the day (`POST /api/v1/admin/orders/:id/extra-payment-returns`, permission `orders:write`), and can withdraw the record.

After a full refund at the payment provider the order is refunded and on hold, as before. It now says why, and an operator can confirm that the customer's other payment is still here. The order is then paid again, stays on hold, and can be invoiced. Before, such an invoice was refused.

The migration adds the table `order_extra_payment_returns` (#3952).
