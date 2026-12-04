---
"@endora-commerce/mod-returns": patch
---

`return_case.erase_personal_data` and `return_case.guest_data.erase` are declared erasures
(manifest `erasureActions`, `specs/189-command-middleware/` T099), each carrying its own erasure
grant, so erasing an anonymised account's return-case personal data — from the event and from the
daily sweep — and erasing a closed guest case's personal data — from the retention sweep and on an
operator's request — pass a deployment's catch-all or prefix `admit`, which refused them before.
Only an `admit` that names the action exactly can hold one. `ReturnErasureService` and
`GuestDataErasure` take an optional `erasure` grant.
