---
'@endora-commerce/admin-kit': patch
---

Issue #2672 — documentation only. The JSDoc on `recordHistoryChanges` no longer lists a caller's `source` among a removal's after-state notes, except on entries recorded before the caller's code moved to its own audit-log column. Behaviour is unchanged.
