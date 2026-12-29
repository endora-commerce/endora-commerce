---
'@endora-commerce/mod-returns': minor
---

The acknowledgement of a consumer's withdrawal does not give up when it cannot be sent (#905). The hourly `returns-housekeeping` pass tries it at every pass during the first day after the statement, then once a day, until it is sent or the customer's address is erased. The administrators are told once, after the fifth failure. A pass takes at most 200, the oldest first by the time they were received. An acknowledgement sent days late states when the statement was received, not when it is sent.

- **The case page shows the acknowledgement**: when it was sent, or, while it is not, how often it was tried, when last, why it failed, and whether the address was erased.
- **Send the confirmation again** (`returns:write`) tries it once through the same send as the hourly pass. It is the Command `return_case.withdrawal_acknowledgement.send`, whose audit entry records whether it went out and the answer by code, never the address.
- **When it cannot go out**, the case offers the text of the acknowledgement in the customer's language, to copy or print. It is the wording the e-mail comes with, not a version the shop edited.
- The bell entry *acknowledgement not sent* points to the case, where the operator can send it again or take its text.
- One try at a time: two operators pressing at once, or a press and the hourly pass, send one message.
- Three nullable columns on `return_withdrawal_statements`: `acknowledgement_last_attempt_at`, `acknowledgement_last_failure` and `acknowledgement_claimed_until`.
