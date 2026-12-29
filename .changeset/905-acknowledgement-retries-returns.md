---
'@endora-commerce/mod-returns': minor
---

The acknowledgement of a consumer's withdrawal no longer gives up after five failed tries (#905). The hourly `returns-housekeeping` pass tries it at every pass during the first day after the statement, then once a day, until it is sent or the customer's address is erased. The administrators are still told once, after the fifth failure. A statement that gave up under the old rule is tried again after the upgrade, without a data migration; a pass still takes at most 200, the oldest first by the time they were received. An acknowledgement sent days late states when the statement was received, as before.

- **The case page shows the acknowledgement**: when it was sent, or, while it is not, how often it was tried, when last, why it failed, and whether the address was erased.
- **Send the confirmation again** (`returns:write`) tries it once through the same send as the hourly pass. It is the Command `return_case.withdrawal_acknowledgement.send`, whose audit entry records whether it went out and the answer by code, never the address.
- **When it cannot go out**, the case offers the text of the acknowledgement in the customer's language, to copy or print. It is the wording the e-mail comes with, not a version the shop edited.
- The bell entry *acknowledgement not sent* now points to the case instead of asking the operator to send the confirmation by hand.
- Two nullable columns on `return_withdrawal_statements`: `acknowledgement_last_attempt_at` and `acknowledgement_last_failure`.
