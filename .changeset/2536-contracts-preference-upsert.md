---
"@endora-commerce/contracts": minor
---

**Breaking (D-307).** `DefaultPreferencePort.upsert` loses its third parameter, the caller's `PreferenceAuditContext`, deprecated since 0.116.0 and ignored since then: it is now `upsert(actor, input)`. The write runs as the `quick_order.default_preference.update` Command, and the Command Bus takes the audit entry's actor and request details from the request. A caller that still passes a third argument no longer compiles: drop it. An implementation or a fake with three parameters no longer compiles either: drop the third.

The `PreferenceAuditContext` type stays exported and is now `@deprecated`: nothing reads it.
