---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-returns': minor
---

An operator can mark a return as a consumer's withdrawal when the statement reached the shop by e-mail or letter, for example about a company's order (issue #3722).

- *Mark as a consumer withdrawal* on the case asks for the day the statement was received and a reason. From then on the case has the refund deadline and its notifications, is listed under *Refunds due to consumers*, needs the consumer's consent to another resolution, and refunds the delivery and the payment surcharge by default when the whole order is withdrawn from in time.
- The mark can be corrected, and undone until the case is settled or money has moved for it. It sends the customer no e-mail.
- The audit log records that a reason was given, not its text. Anonymising the customer's account clears the reason and the day.
- New: `PUT` and `DELETE /api/v1/admin/returns/:id/consumer-withdrawal-mark`, and `withdrawalMark` of the admin's return detail. `reimbursement.receivedAt` of that detail is `null` on a marked case whose customer's data was erased.
