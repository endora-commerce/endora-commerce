---
'@endora-commerce/mod-customers': minor
---

The anonymisation of deleted accounts and the setting `customers.deletion_retention_days` are the Customer accounts module's now. `CUSTOMERS_SETTING_CODES.DELETION_RETENTION_DAYS` is gone: use `CUSTOMER_DELETION_RETENTION_DAYS_SETTING` of `@endora-commerce/contracts`. Deleting and restoring an account works as before, and a restore reads the same value. While that value cannot be read, a restore is refused with `503 CUSTOMER_RESTORE_WINDOW_UNKNOWN`.
