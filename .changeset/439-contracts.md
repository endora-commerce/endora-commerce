---
"@endora-commerce/contracts": minor
---

Product feeds: `earlyRunOnChange` on the feed and in its create and update bodies (`false` when not sent), and `waitingChange` on the feed: since when a change waits, when the run that brings it starts at the earliest, and whether that run is early or scheduled. New schema `productFeedWaitingChangeSchema` with its type `ProductFeedWaitingChange`.

A run's `trigger` can now be `early`. A reader that handles only `manual` and `scheduled` must accept the third value (#439).
