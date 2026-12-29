---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-invoices': patch
---

Issue #3306: a "paid" message from the accounting vendor no longer records a correction that lowers the amount as paid.

- `invoicePaidHostPort.recordPaidFromLedger` leaves `paidTotal` alone on a correction that lowers the amount, logs a warning and records the audit entry `invoice.vendor_paid_not_applied` on the document. A message sent again adds no second entry. An invoice, and an imported correction that raises the amount, are recorded as paid as before.
- A migration sets `paid_total` back to 0 on the corrections issued by the platform whose whole amount was recorded as paid. No other code wrote that value. The migration prints how many it changed. Imported corrections are not changed.
- The PDF of a correction issued before issue #3282 prints its paid amount, so it reads again as it did on the day it was issued.
