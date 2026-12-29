---
'@endora-commerce/mod-returns': minor
---

When the hourly pass cannot clear a refund's bank account number 30 days after the case closed, the administrators who may read returns get a bell entry for the case, not only a line in the log (#905). They are told once per case; a pass that fails again tells nobody again. The time they were told is kept in a new nullable column, `return_cases.refund_account_clear_failure_notified_at`.
