---
"@endora-commerce/platform": minor
---

`readRecordHistory` serves every record history in the platform's own modules, so it takes three things more, all optional: `shows` (entries a reader is not shown at all, left out before paging), `nameAdmins` (what the administrators who acted are called) and `RecordValueChange.holdsEveryName` (a store row that holds a value for every name of its entry). A stored side without values no longer turns an absent state into an empty one (#3628).
