---
'@endora-commerce/mod-returns': minor
---

**Breaking.** A shop's own text of *Return or complaint received* (`return_submitted`) no longer reaches a return that is a consumer's withdrawal: a template of its own confirms it now. Copy what customers need to know there.

A consumer can withdraw from the contract (#905): `GET` and `POST /api/v1/orders/:orderId/withdrawal`, for the account that placed the order, from the moment it is placed until the period ends, also after the account became a company's. The confirmed statement is stored with the server's date and time beside the return case it opens. A repeated `submissionId` answers the first one; with other content it is refused. An account may confirm 10 times an hour, and an administrator signed in as the customer cannot confirm or cancel for them.

- **A new e-mail replaces another.** A return that is a consumer's withdrawal is now confirmed with *Withdrawal from the contract received* (`return_withdrawal_acknowledgement`) instead of *Return or complaint received* (`return_submitted`), also when it is filed with the returns form. It cannot be switched off. It goes to the account's address as well when the consumer stated another one.
- **A cancelled withdrawal has an e-mail** (`return_withdrawal_cancelled`), which says whether the customer or the shop cancelled it. It cannot be switched off either. The submission key of a cancelled withdrawal answers `409 RETURN_WITHDRAWAL_CANCELLED`, on `POST /api/v1/returns` too.
- **A new queue**, `returns-housekeeping`, runs every hour and sends the acknowledgements that did not go out.
- A withdrawal before the order is completed proposes the refund of the delivery and the payment surcharge.
- **Migration:** `return_withdrawal_statements` gets three nullable columns.
- `returns` now depends on `email`, which is always on.
