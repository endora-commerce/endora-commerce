---
'@endora-commerce/mod-tasks': minor
---

The task list and board can be filtered by any person: "Assignees" and "Created by" now find somebody by name, for everybody who may view tasks. A link or a saved view that filters by people shows their names. *My tasks* gets the same "Created by" filter.

New route `GET /api/v1/admin/tasks/lookups/people` (`tasks:read`): the creators and assignees of the tasks the caller may see, by id and display name only.
