---
'@endora-commerce/mod-tasks': minor
'@endora-commerce/contracts': minor
---

The task list, the board and *My tasks* can be filtered by the record tasks belong to, by a linked opportunity, order or quote request, and by the parent task. Before, such a filter could only come from a link. Everybody who may view tasks can use them, and is offered only the records they may see.

`GET /api/v1/admin/tasks/lookups/records` is now open to `tasks:read` and takes `?id=`; a kind of record the caller may not read is still answered empty. New route `GET /api/v1/admin/tasks/lookups/context-filters` (`tasks:read`).
