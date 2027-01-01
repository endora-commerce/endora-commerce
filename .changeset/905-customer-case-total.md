---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
---

The customer's page of a return says what is expected in total, and why a complaint left less of a product (issue #905).

- Under the lines, the delivery and the surcharge stands the total that is expected, the same amount as on the list.
- A line whose refund an earlier complaint lowered says what was paid, how much the complaint already settled, and its number. New: `earlierComplaints` of an item of `ReturnCaseDetail`, in the buyer's view only.
