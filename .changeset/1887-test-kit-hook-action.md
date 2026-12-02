---
"@endora-commerce/test-kit": patch
---

`expectHookableCommand` (from `@endora-commerce/test-kit/command-hooks`) compares the ref's `action`
with the Command's hook key — its `hookAction` when set, else its `action` — the way the Command Bus
looks hooks up (issue #1887). A Command whose `hookAction` the ref does not declare fails, and the
message names both its hook action and its audit action. A Command without `hookAction` is checked
exactly as before.
