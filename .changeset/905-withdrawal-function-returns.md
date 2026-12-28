---
'@endora-commerce/mod-returns': minor
---

A consumer can withdraw from the contract (#905): `GET` and `POST /api/v1/orders/:orderId/withdrawal`, for the account that placed the order, from the moment it is placed until the period ends, also after the account became a company's. The confirmed statement is stored with the server's date and time beside the return case it opens. A repeated `submissionId` answers the first one.

- **A new e-mail replaces another.** A return that is a consumer's withdrawal is now confirmed with *Withdrawal from the contract received* (`return_withdrawal_acknowledgement`) instead of *Return or complaint received* (`return_submitted`), also when it is filed with the returns form. It cannot be switched off. It goes to the account's address as well when the consumer stated another one. A shop that changed the text of `return_submitted` should look at the new template.
- **A cancelled withdrawal has an e-mail** (`return_withdrawal_cancelled`), which says whether the customer or the shop cancelled it. The submission key of a cancelled withdrawal answers `409 RETURN_WITHDRAWAL_CANCELLED`, on `POST /api/v1/returns` too.
- **A new queue**, `returns-housekeeping`, runs every hour and sends the acknowledgements that did not go out.
- A withdrawal before the order is completed proposes the refund of the delivery and the payment surcharge.
