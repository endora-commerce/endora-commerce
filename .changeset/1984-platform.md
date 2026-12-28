---
"@endora-commerce/platform": minor
---

**Breaking.** A merge of two organizations or two projects is refused with `409 RECORD_MERGE_PARTICIPATION_INCOMPLETE` while a module that is on holds an undeclared reference in a table of an overlay module, or in a side table (`extends`) on the merged record whose key has another name than `organizationId` or `projectId`. Both were left out before, and their rows stayed on the archived record without a word. Declare such a table in `merge.participates` of the module's manifest.

The refusal's `details.references` names the module, the entity and the property of each (#1984).
