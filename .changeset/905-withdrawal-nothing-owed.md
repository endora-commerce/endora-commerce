---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
---

No refund deadline while nothing was paid, and no receipt of goods that never left (issue #905).

- A consumer's withdrawal from an order with no recorded payment has no refund deadline: it is not on the overdue list and the bell does not ring. When money arrives, the deadline is back, still counted from the day of the withdrawal. New: `reimbursement.nothingOwed` of the admin's return detail.
- Setting such a case to *Received* when no goods come back records no date of receipt and sends no status e-mail, and the customer goes on reading that there is nothing to send back.
- The settlement form of a complaint says when a full refund would give the whole order back without delivery and the surcharge (`chargesNotReturned`); the guide says how to give them back.
