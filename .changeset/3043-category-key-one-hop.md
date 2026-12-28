---
'@endora-commerce/mod-catalog': patch
---

The *URL keys and redirects* page describes how the reference storefront answers a category's other key without a language prefix: it asks `GET /api/v1/catalog/categories/resolve/:key` in the language the visitor is sent to, and answers one redirect to the category's address there, with the filters kept, instead of two. Nothing the package emits besides that page changes.
