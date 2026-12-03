---
"@endora-commerce/contracts": patch
---

Documentation only: `HookableActionRef.action` is the Command's hook action — its `hookAction` when
set, else its audit action (issue #1887) — so one ref may cover several audit actions. No type or
runtime change.
