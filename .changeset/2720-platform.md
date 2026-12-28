---
"@endora-commerce/platform": minor
---

`readRecordHistory` serves each entry's `callerSource`, and the new `readCallerSource` reads it for a module with a reader of its own. An entry recorded before 0.116.0 carries the code as `stateAfter.source`; it is served from there and left out of the state (#2720).
