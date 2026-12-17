---
'@endora-commerce/platform': patch
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-crm': patch
'@endora-commerce/mod-customer-accounts': patch
'@endora-commerce/mod-orders': patch
'@endora-commerce/mod-organizations': patch
'@endora-commerce/mod-projects': patch
'@endora-commerce/mod-tasks': patch
---

Issue #1989 — documentation only. The JSDoc on `CommandOutcome.after` states that `null` is not a removal marker: a removal's after-state may come out as `{ source }` or `{ extensions }`, and a reader tells a removal by the entry's action. Each module's `withCallerOptions` notes that it turns a `null` after-state into `{ source }`. Behaviour is unchanged.
