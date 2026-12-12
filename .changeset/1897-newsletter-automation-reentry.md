---
"@endora-commerce/mod-newsletter": patch
---

A newsletter automation whose `reentryPolicy` is `every_trigger` now starts a new run when a subscriber matches its trigger again after the previous run ended; it used to behave like `once` (issue #1897). A new migration, `Migration20261211T090810NewsletterAutomationRunOpenUnique`, replaces the unique index `nar_once_unique` with `nar_open_unique`, which covers only a running run, so under either policy two concurrent triggers still start one run. `NewsletterAutomationService.enrol()` keeps `once` to one time: a running or completed run refuses a new one, a cancelled run does not.
