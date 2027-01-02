---
'@endora-commerce/mod-payments': patch
---

A refund to check that is reported again without a reference or a time shows how many times it came, instead of getting lost; once it is checked, the next one is a new warning. A report that comes with a failure of an already paid payment is kept, and a check counts when `admin_notifications` is switched off at that moment (#4036).

Marking a refund as checked sends the number of reports the person saw (`seenCount`, optional). When more came since, it is refused with `409 PAYMENT_REFUND_REPORTED_AGAIN` and the warning shows the new number.
