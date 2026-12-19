---
'@endora-commerce/mod-cms': patch
---

The `cms_page` address source tracks moves: it declares `tracksMoves`, and answers `addressesOf(ids, { includeDependents })` and `listAddresses(channelId, cursor, limit)`. `addressesOf` gives a page's current address in every channel and served language, and with `includeDependents` also those of the child pages whose address includes the parent's. `listAddresses` pages through a channel's served pages in id order and always answers whole pages, so `url_redirects` can leave an automatic redirect when a page's slug or parent changes.
