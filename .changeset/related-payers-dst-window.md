---
'@endora-commerce/mod-related-payers': patch
---

**The daily request limit's "today" starts at the right instant on the days the clocks change.** `dailyWindowStart` applied the store time zone's UTC offset at the current moment to local midnight. On the days the clocks change (in `Europe/Warsaw`, the last Sunday of March and of October) the window therefore began an hour early or late, so a request sent in that hour counted against the wrong day. It now uses the offset that midnight itself had. Nothing else changes.
