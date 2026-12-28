---
"@endora-commerce/platform": patch
---

A record merge's answer holds every field its contract names: `source` and `lastErrorCode` of a merge, and `deferredReason` and `lastErrorCode` of a step, are `null` when empty instead of missing.
