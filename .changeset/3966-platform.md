---
'@endora-commerce/platform': minor
---

Every run of an erasure pass notes how it ended in the new table `erasure_pass_runs`, one row for each pass that has ended a run, without an account or an error text. `GET /api/v1/admin/modules` answers it for each module that keeps personal data, on or off. Uninstalling a module deletes its rows.

`module:uninstall` without `--hard` says so when the module keeps personal data: nothing erases it until the module is installed again.
