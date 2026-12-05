---
'@endora-commerce/contracts': patch
---

JSDoc only, no signature or schema change (issue #2294). `RECORD_MERGE_ERROR_CODES.IN_PROGRESS` now says that it also answers a write that moves a reference **off** a record a running merge has frozen, not only one that names it.
