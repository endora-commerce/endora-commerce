---
"@endora-commerce/mod-organizations": patch
---

The join request's text erasure (`organization.join_request.erase_texts`) is reconciled daily
(issue #2242). The `customer_account.anonymized.v1` subscriber runs it once. A run that an exact
`admit` (a legal hold) refused, one that failed, or an account anonymised while `organizations` was
switched off used to leave the note, the typed company name and the rejection reason in place for
good. A second job scheduler on the join-request expiry queue now walks every account that still
holds a text once a day and erases those of anonymised accounts with the module's erasure grant.
A refused or failed pass is logged at `warn` and retried the next day.
`JoinRequestService.reconcileErasuresInScope` is new, and the service's `accounts` dependency
now needs `findByIds`.
