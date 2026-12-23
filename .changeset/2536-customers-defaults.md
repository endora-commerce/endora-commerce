---
"@endora-commerce/mod-customers": patch
"@endora-commerce/mod-quick-order": patch
---

`PUT /api/v1/me/customer/defaults` no longer builds an audit context for `defaultPreferencePort.upsert`, whose third parameter is removed. The audit entry of the write is unchanged: the Command Bus names its actor and request details.
