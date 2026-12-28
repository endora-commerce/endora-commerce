---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-url-redirects': minor
---

The channel status of URL redirects now says since when the redirects of a channel could not be applied, that the ones applied before keep working, and what to do. Before, the failure was only in the backend's log. A failed channel is tried again every 15 minutes instead of waiting for its next change. The admin API carries the time as `failedSince`.
