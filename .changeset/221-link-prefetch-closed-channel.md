---
'@endora-commerce/mod-settings': patch
---

Switching link prefetching off now also takes effect on a sales channel closed to anonymous visitors (issue #3146). `GET /api/v1/storefront/speculation-rules` answers there without signing in; it says only whether links are prefetched and how eagerly.
