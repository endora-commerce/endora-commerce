---
'@endora-commerce/platform': minor
'@endora-commerce/contracts': patch
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-crm': patch
'@endora-commerce/mod-organizations': patch
'@endora-commerce/mod-projects': patch
---

An `afterCommit` handler is no longer told about a write that did not happen (issue #2252). When a Command changes nothing, for example an edit that sets the values already stored, the Command Bus writes no outbox row for it. Until now it wrote one with an empty `changedFields`. The `beforeCommit` hooks still run, and when one of them notes a write of its own (`noteAuditChanges`), the handlers are told as before.

**If a deployment has its own `afterCommit` handlers:** one that relied on being called for an edit without changes is not called any more. This includes `product.update`, whose documentation promised such a call. A `beforeCommit` hook on the same action still sees every such edit. No handler that ships with the platform relied on it, and rows already waiting are delivered.
