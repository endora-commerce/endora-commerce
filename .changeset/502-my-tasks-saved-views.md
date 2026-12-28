---
'@endora-commerce/mod-tasks': minor
---

*My tasks* has saved views of its own: its filters and sort under a name, for you alone or shared. They are kept apart from the views of *Tasks*, which stay as they are.

New routes `GET`, `POST /api/v1/admin/tasks/mine/list-views` and `PATCH`, `DELETE /api/v1/admin/tasks/mine/list-views/:id` (`tasks:read`). A migration adds the column `screen` to `task_list_saved_views`; existing views belong to *Tasks*.
