---
'@endora-commerce/admin-kit': patch
'@endora-commerce/mod-tasks': patch
'@endora-commerce/mod-audit-logs': patch
---

Issue #1989 — a removal's after-state is `null` or carries only notes about the write (a port caller's `source`, a `reason` code, hook `extensions`), never a field of the removed record, so `null` is not how a reader tells a removal (`specs/conventions/audit-state.md` §8).

- `recordHistoryChanges` (`@endora-commerce/admin-kit/components`) reads an after-state with no key outside `silent` — `{}` included — as no after-state. A removal recorded as `after: { source }` (with `source` silent) or `after: {}` now draws the fields the record had, as `after: null` does, instead of every field as "value → none".
- The Task history shows a `tasks.reminder.*` entry to its setter and recipients by reading `createdById` / `recipientIds` from the side that carries them. A reminder removed through the Task port, whose after-state is `{ source }`, was hidden from them before. `showsReminder` is exported from the service module.
- The audit log screen keeps drawing a removal recorded with an empty after-state as each field struck through to nothing.
