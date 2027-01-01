---
'@endora-commerce/mod-customer-accounts': minor
---

A new setting, *Retention of kept data* (`customer_accounts.kept_data_retention_years`): whole years from 1 to 10, 6 by default. It says how long data kept after an anonymization stays. `keptDataRetentionPort` reads it and fails when there is no usable value.
