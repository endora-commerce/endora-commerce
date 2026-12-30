---
'@endora-commerce/mod-orders': patch
---

The order's return context names the kind of the payment method the order stored (`paymentMethodKind`), so a return's settlement can say who pays a refund out (issue #3859).
