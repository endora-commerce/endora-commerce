---
'@endora-commerce/mod-customer-accounts': minor
---

Deleted customer accounts are anonymised by this module, once a day, also while the Customers module is switched off. It takes over the setting `customers.deletion_retention_days` with every stored value (group *Deleted customer accounts*), and a migration changes its owner. A new value has to be a whole number of at least 1. The job runs on the queue `customer_accounts.anonymization-sweep`; a worker removes the former queue `customers.anonymization.sweep` with its schedule when it starts. `customers.anonymization.admission_refused` in the log keeps its name; the other two lines of the run now begin with `customer_accounts:`.
