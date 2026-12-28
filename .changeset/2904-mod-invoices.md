---
"@endora-commerce/mod-invoices": patch
---

The refunds of returns counted on an invoice are summed by `refundsOutsidePayments` of `@endora-commerce/contracts`, which the order page now uses as well. No amount changes (#2904).
