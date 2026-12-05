---
"@endora-commerce/mod-organizations": patch
---

The join request's text erasure (`organization.join_request.erase_texts`) is reconciled daily
(issue #2242). The `customer_account.anonymized.v1` subscriber runs it once. A run that an exact
`admit` (a legal hold) refused, one that failed, or an account anonymised while `organizations` was
switched off used to leave the note, the typed company name and the rejection reason in place for
good. A second job scheduler on the join-request expiry queue now walks every account that still
holds a text once a day and erases those of anonymised accounts with the module's erasure grant.
An account whose erasure is refused or fails is skipped and the walk goes on, so one such account
cannot hold back the rest; the pass ends with one `warn` giving the number of skipped accounts and
the first five ids, and the next day's pass retries them.
`JoinRequestService.reconcileErasuresInScope` is new, the service's `accounts` dependency now
needs `findByIds`, and the service takes a required `log` (`warn`).
