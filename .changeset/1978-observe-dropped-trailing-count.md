---
"@endora-commerce/platform": patch
---

`command.observe.dropped` now flushes a pending drop count when the once-per-minute window opens after silence, and on `settled()`, so a burst of capped observes no longer loses its trailing count.
