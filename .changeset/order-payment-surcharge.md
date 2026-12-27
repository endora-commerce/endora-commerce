---
"@endora-commerce/contracts": minor
"@endora-commerce/mod-orders": minor
"@endora-commerce/email-components": minor
"@endora-commerce/mod-i18n": minor
---

An order says how much its payment surcharge is (issue #3253). The surcharge was part of the total and shown in no row, so the rows did not add up to it.

- `orderSchema` and `paidOrderDetailSchema` carry `paymentSurcharge`, a number: the payment method's additional price as the order stored it, `0` when there is none or when an older server does not send it. Every order reply carries it: the buyer's, the admin's, the external order API's, and the order an Organization pays for. No amount changes.
- The admin's order page and the order confirmation e-mail show it in a row of its own when it is above zero.
- The confirmation e-mail's summary now names the subtotal as net and the total as gross. `OrderTotalsLabels` gains `paymentSurcharge`, read from the new `core` key `emailComponents.orderTotals.paymentSurcharge`; the texts of `emailComponents.orderTotals.subtotal` and `emailComponents.orderTotals.total` change to "Subtotal net" and "Total gross". A shop's own text of either label is kept as it is.
