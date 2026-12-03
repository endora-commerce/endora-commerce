---
"@endora-commerce/mod-forms": patch
---

`forms.entries.erase_for_account` is a declared erasure (manifest `erasureActions`, `specs/189-command-middleware/`
T099) and carries the module's erasure grant, so deleting an anonymised account's entries — from the
event and from the maintenance reconciliation — passes a deployment's catch-all or prefix `admit`,
which refused it before. Only an `admit` that names the action exactly can hold it.
`eraseForAccountCommand` takes its batch size and an optional `erasure` as an options object, and
`ErasureService` an optional `erasure` grant.
