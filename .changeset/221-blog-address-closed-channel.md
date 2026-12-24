---
'@endora-commerce/mod-blog': patch
---

A blog served under its own URL prefix opens for a signed-in customer on a sales channel closed to anonymous visitors; it answered "not found" there. `GET /api/v1/blog/routing` now answers on such a channel. It names the blog's address prefixes only: posts, categories and tags still require signing in.
