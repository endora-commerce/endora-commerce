---
"@endora-commerce/contracts": patch
---

The third parameter of `DefaultPreferencePort.upsert(actor, input, audit)`, the caller's `PreferenceAuditContext`, is deprecated and is no longer read: the write runs as the `quick_order.default_preference.update` Command, and the Command Bus takes the audit entry's actor and request details from the request. The call and its result are unchanged; keep passing a value until a later breaking release removes the parameter, after which the call is `upsert(actor, input)`.
