---
'@endora-commerce/mod-payments': minor
---

New port `paymentStatementReasonErasurePort`: another module's erasure pass clears the reasons operators stated about an anonymised customer's refunds, also while Payments is off. Payments checks that the account is anonymised and that the order is that customer's or their Organization's.
