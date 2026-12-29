---
'@endora-commerce/admin-kit': minor
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
---

The dates of a consumer's withdrawal say what they are counted from (issue #905).

- The page of the order, the withdrawal form and the e-mail about a cancelled withdrawal say that the last day counts from the day the shop completed the order, and that a customer who received the goods later has longer and may contact the shop. The 7 extra days stay as they are.
- While the shop's own longer return period runs, the form names its last day and no longer says that the 14 days have ended. New: `shopPeriodEndsAt` in the availability of the withdrawal.
- The admin sees the date of filing, of the approval, of the payout and the refund deadline of a case in the time zone the shop counts in, with the zone named. New: `timeZone` in the admin's return detail and in the rows of the returns list that have a deadline.
- The sentence about a withdrawal sent after the 14 days says that one sent on the next working day after a public holiday is to be accepted.
- `formatDateTime` of the admin kit takes an optional time zone and names it after the time.
