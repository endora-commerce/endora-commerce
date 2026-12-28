---
'@endora-commerce/mod-inventory': patch
---

A process start writes one entry to the audit log again. The check for the stock of deleted variants, which `inventory` makes at every start, wrote a second one, "inventory retired variants". It is now part of the entry of the start, "boot: process start"; a check made because `inventory` was switched on, or because a variant was deleted, keeps an entry of its own.

Issue #3558.
