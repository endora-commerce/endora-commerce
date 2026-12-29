---
'@endora-commerce/mod-returns': minor
---

Issue #905 (owner decision of 2026-12-29: the refund account number of an erased account is kept until 30 days after payout). When a customer's account is erased, the bank account number of a consumer's withdrawal stays where a transfer can still follow, and nowhere else. Everything else the erasure cleared still goes at once.

- The number stays when the withdrawal is not settled yet and its case is not marked as owing nothing (`return_cases.nothing_owed`), when its refund is one a person sends and is not marked as paid out, or when it was paid out less than 30 days ago. On every other case it goes at once, as before: the case ended without a refund, was settled another way, or nothing is owed. The confirmation's digest is always cleared.
- The hourly pass that clears account numbers finds a kept number by the case's state, also after the module was off, and clears it 30 days after the payout, closed or not, or as soon as the case ends with nothing to pay out or is marked as owing nothing. Money that arrives afterwards does not bring the number back.
- Nobody can add or change the number on the case of a customer who deleted their account. `PUT /api/v1/admin/returns/:id/refund-account` now always answers `409` with `details.code: 'customer_erased'` on such a case, even while money is still owed. Before, it took a number while money was owed. Its message says that the transfer can still be made and marked as paid out without a number. Clearing the number still works.
- A refund account number is recorded or changed only while a refund is owed or can still be owed, by the rule the erasure keeps a number by: an open withdrawal not marked as owing nothing, or a refund a person sends that is not marked as paid out. `PUT /api/v1/admin/returns/:id/refund-account` answers `409` with `details.code: 'no_refund_owed'` anywhere else; before, a closed case settled as a refund always took one. The admin's detail says which in `refundAccountWritable`, and the case's panel offers the number only then. Deleting the number still works.
- The kept-number notice on the case names the order's recipient as the name for the transfer, and says to ask the customer if the account belonged to somebody else.
- On such a case whose number is gone, *Take back the confirmation* of a payout asks first and says that the number is no longer on the case, so the operator has to ask the customer for it.
- The case page says that the customer deleted their account and until when the number is kept (`refundAccount.keptAfterErasure` of the admin's detail). It does not offer to record or change the number.
- The audit entry of `return_case.erase_personal_data` counts the cases that kept a number (`refundAccountsKept`). It never holds the number.
- The erasure locks the account's cases and their refunds before it decides. A settlement, or a payout being confirmed or taken back, either finishes first or waits for the erasure.
- New: `GET /api/v1/admin/returns/customer-accounts/:customerAccountId/refund-accounts-kept` (`returns:read`), and a note in the dialog that deletes a customer (zone `customer.delete.choices`). The note is shown only when a refund is still owed to that customer, and asks the operator to tell the customer that its account number is kept until 30 days after the payout. When the note cannot be read, or the operator confirms before it is back, the dialog behaves as it does for the newsletter's question.

Numbers cleared before the upgrade do not come back.
