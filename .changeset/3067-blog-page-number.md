---
'@endora-commerce/mod-blog': patch
---

The blog's page describes how the reference storefront reads the page number of the blog index, a category and a tag: by the rules of the product category pages. A respelt number such as `?page=1` or `?page=007` answers one permanent redirect to the list's address, and a malformed one answers `404`; before, both were served. Nothing the package emits besides that page changes.
