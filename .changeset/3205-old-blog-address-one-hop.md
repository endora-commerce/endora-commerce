---
'@endora-commerce/mod-blog': minor
'@endora-commerce/contracts': minor
---

`GET /api/v1/blog/resolve/:key` says whether a key of a post or a category is current or was replaced, without the entry's content. The storefront asks it before it sends a blog address to a language, so a former address without a language prefix takes one permanent redirect instead of two.
