---
'@endora-commerce/mod-megamenu': minor
'@endora-commerce/mod-search': minor
---

Navigation menus and search follow the categories a sales channel shows (issue #2680): on a channel with category assignments, a category is shown when it and every ancestor are assigned there.

- `@endora-commerce/mod-megamenu`: a menu's category links and category-tree panels resolve only categories the request's channel shows, so a link to a category the channel does not show is left out. A change to a category's channel assignment drops the cached menus.
- `@endora-commerce/mod-search`: a product's indexed category slugs on a channel are the categories that channel shows. A change to a category's channel assignment re-projects that category's products on the channel. Every product on the channel is re-projected instead when the channel went from no category assignment to some, or from some to none. That is told from the state recorded for the channel's documents, kept beside the index marks, so several categories changing at once are handled. A full reindex records that state for every channel. `SearchIndexSync` gains `categoryScope(channelId)` and `recordCategoryScope(channelId, restricted)`: a deployment that substitutes the `searchIndexSync` registration must implement both.
