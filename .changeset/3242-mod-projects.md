---
"@endora-commerce/mod-projects": minor
---

**Breaking.** `GET /api/v1/admin/projects/records/:kind/:recordId/project` answers `200` with `{ "data": null }` for a record in no project, and for one in a project the caller may not see. It answered `404 PROJECT_NOT_FOUND`, so every order, quote, sales opportunity and task without a project left an error in the browser. A client that reads the `404` reads the `null` (#3242).
