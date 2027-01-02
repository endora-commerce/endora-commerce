---
'@endora-commerce/mod-payments': minor
---

Staff see a refund that a payment provider reported and that could not simply be booked: a warning in the order's payments says what was reported, when, and what to do, and a bell entry leads there. Somebody with `payments:write` marks it as checked, which the audit log records. A refund above what was paid is booked as before and is now one of them. Every such report is kept in `providerDetails.refundAnomalies`, and a later settlement no longer drops it (#4036).
