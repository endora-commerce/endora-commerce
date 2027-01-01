---
'@endora-commerce/platform': minor
---

Every run of an erasure pass notes how it ended in the new table `erasure_pass_runs`, one row a pass, without an account or an error text. `GET /api/v1/admin/modules` answers it for each module that keeps personal data, on or off. Uninstalling a module deletes its rows.
