---
"@endora-commerce/mod-customers": patch
---

The retention sweep now logs each subject an admission rule refused — an `admit` command middleware
that names `customer_account.anonymized` or `organization.anonymized` exactly, such as a legal hold —
as `customers.anonymization.admission_refused` at `error`, with the account id and the refusal code
only (issue #2161). The tick still fails and the subject stays due, so the daily sweep retries it.
`CustomerDeletionService.sweep` throws an `AnonymizationSweepError`, an `AggregateError` that keeps
each failure beside its account id.
