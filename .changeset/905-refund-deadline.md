---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
---

The admin shows by when a consumer who withdrew has to be refunded (issue #905): 14 days after the shop received the withdrawal.

- The case has a *Refund deadline* card, and the returns list a *Refund due* column, a filter and a sort. *Refunds due to consumers* in the command palette opens the list on what needs attention.
- The refund may be withheld until the goods or the proof of sending arrive, so such a case waits and is not overdue. A case withdrawn before its order was completed does not wait: the goods may never have been sent. A refund that a person sends is due until its payout is confirmed.
- An operator can set an earlier date on which the withdrawal was received, and can take a case out of the deadline with a reason, which is kept.
- The admin bell tells whoever may view returns when such a refund is due soon and when its date has passed.
- Open returns filed before the upgrade get their deadline from the new hourly job `returns-housekeeping`, without a bell for what is late already.
- Anonymising a customer account now also clears the notes an operator wrote about a withdrawal, the evidence note of a consent included. Cases erased earlier lose that note in the migration.
- New: `PUT /api/v1/admin/returns/:id/withdrawal-received-at`, `PUT /api/v1/admin/returns/:id/reimbursement-exclusion`, the optional `reimbursement` of the admin's return detail and list row, and the list query `reimbursement`.
