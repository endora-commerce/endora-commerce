---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-tasks': patch
---

**A private Task is never left assigned to anybody but its Creator, under concurrency too** (issue #1995).

`tasks.task.privacy_change` (to private) and `tasks.task.assignees_change` (on a private Task) now re-check "no assignee but the Creator" inside the Command, under the Task's row lock. Before, the rule was checked only before the Command, on an unlocked read, so `taskCommandPort.setPrivate(id, { private: true })` racing `taskCommandPort.setAssignees(id, { add: [X], remove: [] })` — or the same two changes through two admin `PATCH /api/v1/admin/tasks/:id` requests — could both commit and leave a private Task assigned to X.

Now whichever of the two commits second is refused with `422 TASK_PRIVATE_ASSIGNEE`, the refusal the sequential check already answered, and writes nothing. No input that succeeds on its own is refused; a caller that sees this refusal should re-read the Task and decide again. The `TaskCommandPort.setPrivate` and `setAssignees` JSDoc in `@endora-commerce/contracts` say so, and `setAssignees`' JSDoc now names the one-form rule it already enforced (`set` beside `add` or `remove`, or `add` without `remove`, is `422 VALIDATION_FAILED`).

Patch, not minor: no published refusal code, input shape or method is added or removed — a write that used to commit into a state FR-038 forbids is refused with the code the contract already documented for that state.
