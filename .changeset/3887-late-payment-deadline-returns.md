---
'@endora-commerce/mod-returns': minor
---

A consumer's withdrawal settled with nothing paid out, because the order had no recorded payment (#3757), gets a refund deadline again when a payment opened before still takes the full total (#3887). It is listed under *Refunds due to consumers* for the difference the order owes, with 14 days from the day the payment was received, and the goods rule applies on top. The list shows the amount still owed, the case says when the payment arrived, and the bell rings as for any refund. Recording on the order that the difference was returned (#3765) takes it off the list within an hour; a part recorded leaves the rest listed. A company's order and a case settled with a payout are unchanged. The payment is judged when `payments` reports it, through `paymentReadPort` (a new `degrades-without` dependency), and the owed difference again every hour. Migration: `return_cases.difference_owed` and `difference_due_at`.
