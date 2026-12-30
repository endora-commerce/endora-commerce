---
'@endora-commerce/mod-returns': minor
---

When a customer account is anonymised, the comment the consumer sent with the withdrawal function is deleted with their name and address (#905). It was kept as the case's first comment. The audit entry of `return_case.erase_personal_data` names it as `withdrawalComment`. Later replies, and the comment of a return filed through the returns form, stay.
