---
---

Comments only: in `@endora-commerce/mod-tasks`, `followDueMoment` (relative reminders removed with a due date) and `recordReassignments` (Tasks moved off a removed status or priority) each carry a `command-coverage-ignore` comment saying why their audit-log rows stay separate from the parent Command's entry. No code, export or audit-log entry changes.
