---
'@endora-commerce/contracts': minor
---

A gateway module can report a refund that somebody has to check: write a `RefundAnomalyReport` (`refundAnomalyReportSchema`) under `REFUND_ANOMALY_KEY` in a payment's `providerDetails`. `REFUND_ANOMALY_REASONS` lists the reasons the admin panel words itself, any other text is allowed, and `refundAnomaliesOf` reads all that a payment keeps (#4036).
