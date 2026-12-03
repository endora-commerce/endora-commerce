---
"@endora-commerce/mod-returns": patch
---

`return_case.erase_personal_data` is a declared erasure (manifest `erasureActions`,
`specs/189-command-middleware/` T099) and carries the module's erasure grant, so erasing an
anonymised account's return-case personal data — from the event and from the daily sweep — passes a
deployment's catch-all or prefix `admit`, which refused it before. Only an `admit` that names the
action exactly can hold it. `ReturnErasureService` takes an optional `erasure` grant.
