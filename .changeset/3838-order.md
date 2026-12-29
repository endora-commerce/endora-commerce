---
"@endora-commerce/mod-orders": minor
"@endora-commerce/mod-payments": minor
"@endora-commerce/mod-invoices": patch
"@endora-commerce/mod-i18n": patch
---

The order page says what is true of the payment, the shipment and the invoice (#3838). *Payment & invoices* names an order that was marked as paid or refunded without a payment attempt, with the date; a pending shipment explains that its status is the carrier's answer. *Issue invoice* is no longer offered on an order that has an invoice, nor to a role that may not issue one, and the refusal behind it names the existing invoice (`409 VERSION_CONFLICT`, `details.code: "invoice_exists"`).

`GET /api/v1/admin/orders/:id/payments` answers `order: { paymentStatus, changedAt }` beside `data`.
