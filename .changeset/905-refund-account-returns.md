---
'@endora-commerce/mod-returns': minor
---

A consumer who withdraws from an order whose payment cannot be returned the way it came may give a bank account number and the consent to a refund by transfer (#905). Both are optional and never hold the withdrawal back: a number that is not valid is not kept, and the answer and the acknowledgement e-mail say so.

- **Operators** record, replace and delete both in the *Consumer withdrawal* panel, for a customer who gives them by e-mail or telephone. Everybody who may read the case sees the number masked; the whole one needs `returns:write`, and each reading is in the audit log.
- **The number is deleted** 30 days after the case was closed and its refund was made, whichever is later (for a refund a person sends: after an operator confirmed the payout), by the hourly `returns-housekeeping` queue, and with the customer's personal data.
- **The e-mails of a withdrawal name the shop's contact** (`shopContact`): the customer service address, or the main one, and the telephone number of its settings.
- **The acknowledgement e-mail has a new variable**, `refundAccountRejected`. A shop that changed the text of `return_withdrawal_acknowledgement` adds it to say that a number was not kept.
