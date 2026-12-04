---
'@endora-commerce/mod-tasks': minor
'@endora-commerce/contracts': patch
---

**`TaskCommandPort` no longer changes another administrator's draft under the bare system scope** (issue #1995 item 3; `specs/186-aggregate-ports/` R-23.3).

**Breaking change: a call that used to succeed is now refused.** A draft is its Creator's until they publish it, and `publish` already refused the bare `withSystemScope`; the writes whose result that `publish` then announced are now refused the same way. Types and refusal codes are unchanged.

| Under bare `withSystemScope`, on another administrator's draft | Was | Is |
| --- | --- | --- |
| `update`, `setParent`, `setPriority`, `setTags`, `setAssignees`, `setStatus`, `setCustomFieldValues`, `unrelate`, `unlink` | written into the draft | `403 FORBIDDEN`, nothing written |
| `setParent` of another Task naming the draft as its parent | written | `403 FORBIDDEN`, nothing written |

Unchanged: `delete` and `deleteInContext` (deleting a draft stays open), every admin route and screen, the module's own maintenance, and another administrator's private draft, which still answers `403 TASK_PRIVATE_READ_ONLY`.

To change a draft from a worker, run the call acting for its Creator: `withSystemScopeActingFor(creatorId, reason)`. Or leave drafts alone (`TaskRecord.draft`).

`@endora-commerce/contracts`: the `TaskCommandPort` JSDoc ("Whose Tasks") states the rule; no type changes.
