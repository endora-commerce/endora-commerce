---
"@endora-commerce/platform": minor
---

`readRecordHistory` serves each entry's `callerSource`, the code the caller of the write named itself with. An entry recorded before 0.116.0 carries it as `stateAfter.source`; it is served from there, and the same value is not listed again as a changed field (#2720).
