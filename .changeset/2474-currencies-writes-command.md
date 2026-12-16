---
"@endora-commerce/mod-currencies": patch
---

A currency write runs as a Command, on both admin surfaces: a create as `currency.create`, the `PUT /api/v1/admin/currencies/:code` upsert as `currency.upsert`, an update as `currency.update`, a default promotion as `currency.set_default` and a removal as `currency.delete`. The write and its one audit-log entry commit together, and the entry names the operator the Command Bus resolves from the request; for an admin user it now also carries the request's address and user agent, which these entries left empty until now. The action names, the object and the recorded state are unchanged. A default promotion stays one entry, about the promoted currency; the previous default is demoted in the same transaction, so a promotion that fails leaves it the default. A refused write records nothing, as before. `CurrencyService` takes the Command Bus as its second constructor argument, and no longer takes an audit writer.
