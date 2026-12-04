---
"@endora-commerce/mod-organizations": patch
---

`organization.join_request.erase_texts` is a declared erasure (manifest `erasureActions`,
`specs/189-command-middleware/` T102) and carries the module's erasure grant, so erasing the free
texts of an anonymised account's join requests passes a deployment's catch-all or prefix `admit`,
which refused it before. It runs as the root Command of the `customer_account.anonymized.v1`
subscriber, not as a child of the anonymisation. Only an `admit` that names the action exactly can
hold it. `makeEraseJoinRequestTextsCommand` takes a required `erasure`, and `JoinRequestService` a
required `erasure` grant.
