---
'@endora-commerce/contracts': minor
'@endora-commerce/mod-catalog': patch
'@endora-commerce/mod-filter-landing-pages': patch
'@endora-commerce/mod-url-redirects': minor
---

Assigning a category to a sales channel, or removing it, now checks the addresses for automatic redirects on that channel only, not on every channel. An address source's `changedIds` can answer `{ channelId }`, every entity of its type on one channel; the type of the answer is `ChangedAddresses`.
