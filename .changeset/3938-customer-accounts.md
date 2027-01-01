---
'@endora-commerce/mod-customer-accounts': minor
---

A new setting, *Retention of kept data* (`customer_accounts.kept_data_retention_years`): whole years from 1 to 10, 6 by default. It says how long data kept after an anonymization stays. `keptDataRetentionPort` reads it and fails when there is no usable value.

The proofs of e-mail consents are kept for this period instead of a fixed six years, those of accounts and those of newsletter subscribers. The deletion date is set when a proof is archived; proofs archived before keep theirs. While the setting cannot be read, no account with consents is anonymized and no subscriber with consents is deleted.
