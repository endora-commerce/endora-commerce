---
'@endora-commerce/contracts': minor
---

Issue #2583: a task status's or priority's name may be written in any translation language, not only English and Polish.

- `TaskLocalizedNameSchema`, and so the `name` of `CreateTaskStatusBodySchema`, `UpdateTaskStatusBodySchema`, `CreateTaskPriorityBodySchema` and `UpdateTaskPriorityBodySchema`, takes a name per translation language: a lower-case primary subtag such as `de`, as the Languages screen lists them. English is required, because the record's default name is its English name. Polish is no longer required. Each name is trimmed, from 1 to 120 characters. A key that is not a lower-case primary subtag (`DE`, `de-DE`) is refused.
- Every body the old schema accepted is still accepted. `TaskLocalizedName` is now `{ en: string; [language: string]: string }`.
