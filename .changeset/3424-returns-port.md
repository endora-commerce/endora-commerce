---
'@endora-commerce/contracts': patch
'@endora-commerce/mod-returns': patch
---

`unfinishedSettlementReadPort` no longer has `timeZoneFor`: the day an invoice that waited for a return was due is read in the time zone its other days are read in. No release carried the method.
