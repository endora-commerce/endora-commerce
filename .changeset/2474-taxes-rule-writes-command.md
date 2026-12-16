---
"@endora-commerce/mod-taxes": patch
---

A tax rule write runs as a Command: `PUT /api/v1/admin/taxes/:code` as `tax.upsert` and `DELETE /api/v1/admin/taxes/:id` as `tax.delete`. The write and its one audit-log entry commit together, and the entry names the operator the Command Bus resolves from the request. The action names, the object and the recorded state are unchanged. A rule saved as the default now clears the previous default rule in the same transaction, so a refused write (for example an unrecognised country code) leaves the previous default rule in place; until now it was cleared before the write was checked. `TaxService` takes the Command Bus as its second constructor argument, in place of the audit writer it took last.
